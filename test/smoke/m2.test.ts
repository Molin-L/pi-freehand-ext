// M2 smoke tests (F10): context_edit wiring, compaction policy and turn records.
// Each run gets its own agent and session dirs (env overrides), so a script turn
// can read entry ids from the session file and models.json can shrink the window.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runPi, type RunPiOptions } from "./harness.ts";
import type { FakeApi, Turn } from "./fake-server.ts";

type Entry = { id: string; type: string; message?: { role: string; content: unknown; toolCallId?: string } };
type Block = { type: string; id?: string; tool_use_id?: string; is_error?: boolean };
type Msg = { role: string; content: unknown; tool_calls?: { id: string }[]; tool_call_id?: string };
type Payload = { tools?: ({ name: string } | { function: { name: string } })[]; messages: Msg[] };

const strip = (x: unknown) => JSON.stringify(x, (k, v) => (k === "cache_control" ? undefined : v));
const blocks = (m: Msg): Block[] => (Array.isArray(m.content) ? (m.content as Block[]) : []);
const done: Turn = { text: "Done." };
const call = (name: string, input: Record<string, unknown>): Turn => ({ toolCalls: [{ name, input }] });

type Run = { payloads: Payload[]; entries: () => Entry[]; log: () => Record<string, unknown>[] };

async function run(opts: {
  script: (Turn | ((entries: () => Entry[]) => Turn))[]; api?: FakeApi; args?: string[]; prompt?: string;
  window?: number; settings?: Record<string, unknown>; extensions?: string[];
}, onStart?: (r: Run) => void): Promise<Run> {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "freehand-m2-")));
  const agentDir = join(tmp, "agent");
  const sessionDir = join(tmp, "sessions");
  for (const d of [agentDir, sessionDir]) mkdirSync(d);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify(opts.settings ?? {}));
  if (opts.window !== undefined) {
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fake: { modelOverrides: { "fake-model": { contextWindow: opts.window } } } } }));
  }
  const file = (log: boolean) => {
    const f = readdirSync(sessionDir, { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".jsonl") && n.endsWith(".freehand.jsonl") === log);
    return f.length === 0 ? [] : readFileSync(join(sessionDir, f[0]!), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  const entries = () => file(false) as unknown as Entry[];
  onStart?.({ payloads: [], entries, log: () => file(true) });
  // The fake server reads script[n] when request n arrives, so a getter sees the ids written so far.
  const script: Turn[] = [];
  opts.script.forEach((t, i) => Object.defineProperty(script, i, { enumerable: true, get: () => (typeof t === "function" ? t(entries) : t) }));
  const r = await runPi({
    script, api: opts.api, args: opts.args ?? ["--freehand", "on"], prompt: opts.prompt,
    extensions: opts.extensions ?? ["src/index.ts"], env: { PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessionDir },
  } satisfies RunPiOptions);
  return { payloads: r.payloads as Payload[], entries, log: () => file(true) };
}

const resultOf = (callId: string) => (es: () => Entry[]) => es().find((e) => e.message?.role === "toolResult" && e.message.toolCallId === callId)!;
const assistantOf = (callId: string) => (es: () => Entry[]) =>
  es().find((e) => e.message?.role === "assistant" && blocks(e.message as Msg).some((b) => b.type === "toolCall" && b.id === callId))!;
const firstUser = (es: () => Entry[]) => es().find((e) => e.message?.role === "user")!;
const edit = (target: (es: () => Entry[]) => Entry, op: string) => (es: () => Entry[]) => call("context_edit", { id: target(es).id, op });
const toolResultBlock = (p: Payload, callId: string) => p.messages.flatMap(blocks).find((b) => b.type === "tool_result" && b.tool_use_id === callId);

// Every tool call has its result right after it, and every result has its call.
function assertPaired(p: Payload, api: FakeApi): void {
  const msgs = p.messages;
  msgs.forEach((m, i) => {
    if (api === "anthropic-messages") {
      const uses = blocks(m).filter((b) => b.type === "tool_use").map((b) => b.id);
      const next = msgs[i + 1] ? blocks(msgs[i + 1]!).filter((b) => b.type === "tool_result").map((b) => b.tool_use_id) : [];
      if (uses.length > 0) assert.deepEqual(next.sort(), uses.sort(), `tool_use in message ${i} answered by the next message`);
      const results = blocks(m).filter((b) => b.type === "tool_result").map((b) => b.tool_use_id);
      const prev = i > 0 ? blocks(msgs[i - 1]!).filter((b) => b.type === "tool_use").map((b) => b.id) : [];
      for (const id of results) assert.ok(prev.includes(id), `tool_result ${id} follows its tool_use`);
    } else if (m.role === "assistant" && m.tool_calls?.length) {
      const run: string[] = [];
      for (let j = i + 1; msgs[j]?.role === "tool"; j++) run.push(msgs[j]!.tool_call_id!);
      assert.deepEqual(run.sort(), m.tool_calls.map((c) => c.id).sort(), `tool_calls in message ${i} answered`);
    } else if (m.role === "tool") {
      let j = i - 1;
      while (msgs[j]?.role === "tool") j--;
      assert.ok(msgs[j]?.tool_calls?.some((c) => c.id === m.tool_call_id), `tool message ${m.tool_call_id} follows its call`);
    }
  });
}

test("context_edit: two tools; omit puts a stub in the next payload, the session keeps the original, restore is byte-equal", async () => {
  const result = resultOf("toolu_0_0");
  const r = await run({ script: [call("bash", { command: "printf 'OUT%s\\n' 42; seq 1 200" }), edit(result, "omit"), edit(result, "restore"), done] });
  const [p0, p1, p2, p3] = r.payloads;
  assert.equal(r.payloads.length, 4);
  assert.deepEqual((p0!.tools ?? []).map((t) => ("name" in t ? t.name : t.function.name)), ["bash", "context_edit"]);
  const id = result(r.entries).id;
  assert.match(JSON.stringify(toolResultBlock(p1!, "toolu_0_0")), /OUT42/);
  assert.match(JSON.stringify(toolResultBlock(p2!, "toolu_0_0")), new RegExp(`\\[omitted ${id}: bash result, \\d+ tokens; context_edit restore ${id} brings it back\\]`));
  assert.ok(!JSON.stringify(p2).includes("OUT42"), "the original output is gone from the omit payload");
  assert.match(JSON.stringify(result(r.entries).message!.content), /OUT42/, "the session file keeps the original");
  assert.equal(strip(toolResultBlock(p3!, "toolu_0_0")), strip(toolResultBlock(p1!, "toolu_0_0")));
  const turns = r.log().filter((x) => x.type === "turn");
  assert.deepEqual(turns.map((t) => t.edits), [0, 1, 1, 0]);
  assert.ok((turns[1]!.edit_tokens_removed as number) > 0, "omit removes tokens");
});

for (const api of ["anthropic-messages", "openai-completions"] as const) {
  test(`context_edit: omit of an assistant entry with tool calls keeps every call paired (${api})`, async () => {
    const callId = api === "anthropic-messages" ? "toolu_0_0" : "call_0_0";
    const r = await run({ api, script: [call("bash", { command: "echo x" }), edit(assistantOf(callId), "omit"), done] });
    assert.equal(r.payloads.length, 3);
    for (const p of r.payloads) assertPaired(p, api);
    assert.ok(JSON.stringify(r.payloads[1]).includes(callId));
    assert.ok(!JSON.stringify(r.payloads[2]).includes(callId), "the call and its result are both omitted");
  });
}

test("context_edit right after an omit sees it: replace on the omitted call's result errors, restore brings the pair back", async () => {
  const result = resultOf("toolu_0_0");
  const replace = (es: () => Entry[]) => call("context_edit", { id: result(es).id, op: "replace", text: "new" });
  const r = await run({ script: [call("bash", { command: "echo x" }), edit(assistantOf("toolu_0_0"), "omit"), replace, edit(result, "restore"), done] });
  const [, p1, p2, p3, p4] = r.payloads;
  assert.equal(r.payloads.length, 5);
  for (const p of r.payloads) assertPaired(p, "anthropic-messages");
  assert.ok(!JSON.stringify(p2).includes("toolu_0_0"), "omit removed the call and its result");
  assert.deepEqual(p3!.messages.slice(0, p2!.messages.length).map(strip), p2!.messages.map(strip), "the replace changes nothing");
  const err = toolResultBlock(p3!, "toolu_2_0");
  assert.equal(err?.is_error, true);
  assert.match(JSON.stringify(err), /is omitted; restore/);
  assert.equal(strip(toolResultBlock(p4!, "toolu_0_0")), strip(toolResultBlock(p1!, "toolu_0_0")), "restore of the result brings back the pair");
  assert.ok(p4!.messages.flatMap(blocks).some((b) => b.type === "tool_use" && b.id === "toolu_0_0"));
});

test("meter: after an omit, later meters report the stub size, not the pre-omit size", async () => {
  const result = resultOf("toolu_0_0");
  const r = await run({
    script: [call("bash", { command: "seq 1 300" }), edit(result, "omit"), call("bash", { command: "echo y" }), done],
    settings: { freehand: { meter_top_n: 50 } },
  });
  const id = result(r.entries).id;
  const meters = r.entries().filter((e) => e.type === "custom_message").map((e) => String((e as { content?: unknown }).content));
  const size = (m: string) => Number(new RegExp(`largest .*\\b${id} (\\d+(?:\\.\\d+)?k?)`).exec(m)?.[1]?.replace("k", "e3"));
  assert.equal(meters.length, 3);
  assert.ok(size(meters[0]!) > 200, `pre-omit size in ${meters[0]}`);
  assert.ok(size(meters[1]!) < 100 && size(meters[2]!) < 100, `stub size in ${meters[1]} and ${meters[2]}`);
  const turns = r.log().filter((x) => x.type === "turn");
  assert.ok((turns[1]!.context_tokens as number) < (turns[0]!.context_tokens as number), "context_tokens drops in the omit turn");
});

test("context_edit on the first user message is an error and changes nothing", async () => {
  const r = await run({ script: [call("bash", { command: "echo x" }), edit(firstUser, "omit"), done] });
  const [, p1, p2] = r.payloads;
  assert.deepEqual(p2!.messages.slice(0, p1!.messages.length).map(strip), p1!.messages.map(strip));
  const err = toolResultBlock(p2!, "toolu_1_0");
  assert.equal(err?.is_error, true);
  assert.match(JSON.stringify(err), /cannot be edited/);
  assert.ok(!r.entries().some((e) => e.type === "context_edit"));
});

const compactionSettings = { compaction: { keepRecentTokens: 1 } };
const compactions = (r: Run) => r.entries().filter((e) => e.type === "compaction").length;

test("threshold compaction is cancelled while the mode is on", async () => {
  // Window 12: usage (10 in, 5 out) is over the threshold but not an overflow.
  const script = [call("bash", { command: "echo x" }), done, { text: "Summary." }, { text: "Summary." }];
  const on = await run({ script, window: 12, settings: compactionSettings });
  assert.equal(compactions(on), 0);
  assert.equal(on.log().filter((x) => x.type === "overflow").length, 0);
  const off = await run({ script, window: 12, settings: compactionSettings, args: [] });
  assert.ok(compactions(off) > 0, "the same run compacts with the mode off");
});

test("overflow with policy compact: one compaction, an overflow record and `overflow compact` in the next meter", async () => {
  // Window 8: a 10-token input on a completed response is an overflow; pi's summary takes two requests.
  const summary = { text: "Summary." };
  const r = await run({
    script: [call("bash", { command: "echo a" }), done, summary, summary, call("bash", { command: "echo b" }), done, summary, summary],
    window: 8, settings: compactionSettings, args: ["--freehand", "on", "go"], prompt: "again",
  });
  const entries = r.entries();
  const again = entries.findIndex((e) => e.message?.role === "user" && JSON.stringify(e.message.content).includes("again"));
  assert.equal(entries.slice(0, again).filter((e) => e.type === "compaction").length, 1, "one compaction for the first overflow");
  const log = r.log();
  const overflows = log.filter((x) => x.type === "overflow");
  assert.deepEqual(overflows.map((x) => x.policy), ["compact", "compact"], "the second prompt's final answer overflows again");
  assert.equal(compactions(r), overflows.length, "one compaction per overflow");
  const turns = log.filter((x) => x.type === "turn");
  assert.deepEqual(turns.map((t) => t.overflows), [0, 0, 1, 0]);
  const meters = r.entries().filter((e) => e.type === "custom_message").map((e) => String((e as { content?: unknown }).content));
  assert.equal(meters.length, 2);
  assert.ok(!meters[0]!.includes("overflow"));
  assert.match(meters[1]!, / \| overflow compact$/);
  assert.ok(r.payloads.some((p) => strip(p).includes(meters[1]!)), "the next request carries that meter");
});

test("overflow with policy fail: pi exits 1, no compaction, no further request, and the run log holds a fail record", async () => {
  let r: Run | undefined;
  const opts = {
    script: [call("bash", { command: "echo a" }), done, done], window: 8, args: ["--freehand", "on", "go"], prompt: "again",
    settings: { ...compactionSettings, freehand: { overflow_policy: "fail" } },
  };
  await assert.rejects(run(opts, (x) => (r = x)), /pi exited with 1[\s\S]*overflow_policy fail; stopping the run/);
  assert.equal(compactions(r!), 0);
  const messages = r!.entries().filter((e) => e.type === "message").map((e) => e.message!.role);
  assert.deepEqual(messages, ["system", "user", "assistant", "toolResult", "assistant"], "the second prompt is never sent");
  assert.deepEqual(r!.log().filter((x) => x.type === "overflow").map((x) => x.policy), ["fail"]);
});

test("run log: one turn record per turn with the D36 fields and per-turn timeouts and jobs", { timeout: 30_000 }, async () => {
  const r = await run({ script: [call("bash", { command: "sleep 3", timeout: 1 }), call("bash", { command: "sleep 30", detach: true }), done] });
  const turns = r.log().filter((x) => x.type === "turn");
  assert.equal(turns.length, 3);
  const fields = ["type", "ts", "session_id", "turn", "provider", "model", "input_tokens", "output_tokens", "cached_tokens", "cache_write_tokens",
    "cost_usd", "context_tokens", "edits", "edit_tokens_removed", "timeouts", "jobs_started", "jobs_running", "overflows"];
  for (const t of turns) assert.deepEqual(Object.keys(t).sort(), [...fields].sort());
  assert.deepEqual(turns.map((t) => [t.turn, t.provider, t.model, t.input_tokens, t.output_tokens]), [1, 2, 3].map((n) => [n, "fake", "fake-model", 10, 5]));
  assert.deepEqual(turns.map((t) => [t.timeouts, t.jobs_started, t.edits]), [[1, 0, 0], [0, 1, 0], [0, 0, 0]]);
});
