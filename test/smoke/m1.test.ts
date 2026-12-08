// M1 smoke tests (F7): mode switch, prompt, tool set, bash timeout and jobs,
// meter placement, mode records. pi reads project settings only for a trusted
// project, so runs with project settings pass `--approve`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULTS, renderPrompt } from "../../src/config.ts";
import { runPi, type RunPiOptions, type RunPiResult } from "./harness.ts";
import type { Turn } from "./fake-server.ts";

type Msg = { role: string; content: unknown };
type Payload = { system?: { text: string }[]; tools?: { name: string }[]; messages: Msg[] };

const ext = ["src/index.ts"];
const oneCall = (input: Record<string, unknown>): Turn[] => [{ text: "Running.", toolCalls: [{ name: "bash", input }] }, { text: "Done." }];
const run = (opts: Omit<RunPiOptions, "extensions">) => runPi({ ...opts, extensions: ext });
const anthropic = (r: RunPiResult) => r.payloads as Payload[];
const toolNames = (p: Payload) => (p.tools ?? []).map((t) => t.name);
const systemText = (p: Payload) => (p.system ?? []).map((s) => s.text).join("");
const text = (p: Payload) => JSON.stringify(p.messages);
// Anthropic moves the cache_control breakpoint to the last user message each request.
const strip = (m: Msg) => JSON.stringify(m, (k, v) => (k === "cache_control" ? undefined : v));
const isMeter = (m: Msg) => m.role === "user" && JSON.stringify(m.content).includes("[harness] turn ");

function runLogRecords(r: RunPiResult): Record<string, unknown>[] {
  const files = readdirSync(r.sessionDir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".freehand.jsonl"));
  assert.equal(files.length, 1, "one run log in the session folder");
  return readFileSync(join(r.sessionDir, files[0]!), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("mode on via project settings: first payload has the rendered prompt only and tools [bash, context_edit]", async () => {
  const r = await run({ script: oneCall({ command: "echo hi" }), args: ["--approve"], settings: { project: { mode: "on" }, global: { mode: "off" } } });
  const first = anthropic(r)[0]!;
  assert.equal(systemText(first), renderPrompt(DEFAULTS, { cwd: r.cwd }));
  assert.deepEqual(toolNames(first), ["bash", "context_edit"]);
  const turn = ["turn", undefined, undefined, undefined];
  assert.deepEqual(runLogRecords(r).map((x) => [x.type, x.from, x.to, x.source]), [["mode", "off", "on", "project"], turn, turn]);
});

test("bash timeout: `timeout: 1` on `sleep 5` returns a timeout result in the next payload", { timeout: 30_000 }, async () => {
  const r = await run({ script: oneCall({ command: "sleep 5", timeout: 1 }), args: ["--freehand", "on"] });
  assert.match(text(anthropic(r)[1]!), /exit: timeout after 1s/);
});

for (const api of ["anthropic-messages", "openai-completions"] as const) {
  test(`meter: one meter at the end after a tool result; earlier messages unchanged (${api})`, async () => {
    const script: Turn[] = [
      { toolCalls: [{ name: "bash", input: { command: "echo one" } }] },
      { toolCalls: [{ name: "bash", input: { command: "echo two" } }] },
      { text: "Done." },
    ];
    const r = await run({ script, api, args: ["--freehand", "on"] });
    const payloads = r.payloads as Payload[];
    assert.equal(payloads.length, 3);
    for (let i = 1; i < payloads.length; i++) {
      const msgs = payloads[i]!.messages;
      assert.ok(isMeter(msgs.at(-1)!), `payload ${i} ends with the meter`);
      const lastResult = msgs.findLastIndex((m) => JSON.stringify(m).includes(i === 1 ? "one" : "two") && !isMeter(m));
      assert.equal(msgs.slice(lastResult + 1).filter(isMeter).length, 1, `exactly one meter after the tool result in payload ${i}`);
      const prev = payloads[i - 1]!.messages;
      assert.deepEqual(msgs.slice(0, prev.length).map(strip), prev.map(strip), `payload ${i} keeps payload ${i - 1} byte-identical`);
    }
  });
}

test("precedence: --freehand on beats project mode off", async () => {
  const r = await run({ script: [{ text: "Done." }], args: ["--approve", "--freehand", "on"], settings: { project: { mode: "off" } } });
  assert.deepEqual(toolNames(anthropic(r)[0]!), ["bash", "context_edit"]);
  assert.equal(runLogRecords(r)[0]!.source, "flag");
});

test("precedence: project mode off beats global mode on", async () => {
  const r = await run({ script: [{ text: "Done." }], args: ["--approve"], settings: { project: { mode: "off" }, global: { mode: "on" } } });
  assert.ok(toolNames(anthropic(r)[0]!).length > 1, "built-in tools stay");
  assert.ok(!systemText(anthropic(r)[0]!).startsWith("You have two tools"));
});

test("/freehand off mid-session restores the previous tools and prompt and logs a command record", async () => {
  const off = await runPi({ script: [{ text: "Done." }] });
  const script: Turn[] = [...oneCall({ command: "echo hi" }), { text: "Again." }];
  const r = await run({ script, args: ["--freehand", "on", "go", "/freehand off"], prompt: "again" });
  const payloads = anthropic(r);
  assert.equal(payloads.length, 3);
  assert.deepEqual(toolNames(payloads[1]!), ["bash", "context_edit"]);
  const after = payloads[2]!;
  assert.deepEqual(toolNames(after).sort(), toolNames(anthropic(off)[0]!).sort());
  // D7: our bash stays in place of the built-in, so pi's default prompt loses the
  // two lines that come from the built-in bash's prompt snippet; nothing else differs.
  const builtinBashLines = ["- bash: Execute bash commands (ls, grep, find, etc.)\n", "- You can inspect PI_* environment variables for current model and session details.\n"];
  const expected = builtinBashLines.reduce((s, line) => s.replace(line, ""), systemText(anthropic(off)[0]!));
  assert.equal(systemText(after).split(r.cwd).join("<cwd>"), expected.split(off.cwd).join("<cwd>"));
  const turn = ["turn", undefined, undefined, undefined];
  assert.deepEqual(runLogRecords(r).map((x) => [x.type, x.from, x.to, x.source]), [["mode", "off", "on", "flag"], turn, turn, ["mode", "on", "off", "command"]]);
});

test("a detached `sleep 60` job is gone after pi exits", async () => {
  const r = await run({ script: oneCall({ command: "sleep 60", detach: true }), args: ["--freehand", "on"] });
  const pid = Number(/job j1 pid (\d+) log /.exec(text(anthropic(r)[1]!))?.[1]);
  assert.ok(pid > 0, "the tool result names the job pid");
  assert.throws(() => process.kill(-pid, 0), { code: "ESRCH" });
});
