import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { createBashTool, createJobs, type Jobs } from "../../src/bash.ts";

const dir = mkdtempSync(join(tmpdir(), "freehand-bash-"));
const ctx = { cwd: dir } as ExtensionToolContext;

function setup(over: { timeoutDefaultS?: number; timeoutCeilingS?: number; outputCapBytes?: number; jobs?: Jobs } = {}) {
  return createBashTool({
    timeoutDefaultS: over.timeoutDefaultS ?? 30,
    timeoutCeilingS: over.timeoutCeilingS ?? 30,
    outputCapBytes: over.outputCapBytes ?? 50_000,
    outDir: () => join(dir, "session"),
    jobs: over.jobs ?? createJobs(),
  });
}

async function run(bash: ReturnType<typeof setup>, params: { command: string; timeout?: number; detach?: boolean }) {
  const res = await bash.tool.execute("id", params, undefined, undefined, ctx);
  const first = res.content[0];
  assert.equal(first?.type, "text");
  return { text: first.type === "text" ? first.text : "", details: res.details as Record<string, unknown> };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("the tool is named bash and reports the exit code", async () => {
  const bash = setup();
  assert.equal(bash.tool.name, "bash");
  const r = await run(bash, { command: "echo out; echo err >&2; exit 3" });
  assert.equal(r.text, "out\nerr\nexit: 3");
  assert.deepEqual(r.details, { exitCode: 3, timedOut: false, capped: false, outputPath: undefined });
});

test("a timeout kills the group and returns partial output", async () => {
  const bash = setup();
  const t0 = Date.now();
  const r = await run(bash, { command: "echo early; echo $$ > group.pid; (sleep 10; echo late) & sleep 10; echo late", timeout: 2 });
  assert.ok(Date.now() - t0 < 3000);
  assert.match(r.text, /early/);
  assert.doesNotMatch(r.text, /late/);
  assert.match(r.text, /exit: timeout after 2s$/);
  assert.equal(r.details.timedOut, true);
  assert.equal(bash.timeoutCount(), 1);
  const pgid = Number(readFileSync(join(dir, "group.pid"), "utf8"));
  await sleep(100);
  assert.equal(alive(-pgid), false);
});

test("a timeout above the ceiling is clamped to the ceiling", async () => {
  const bash = setup({ timeoutCeilingS: 1 });
  const t0 = Date.now();
  const r = await run(bash, { command: "sleep 5", timeout: 5 });
  assert.ok(Date.now() - t0 < 2000);
  assert.match(r.text, /exit: timeout after 1s$/);
  assert.equal(bash.timeoutCount(), 1);
});

test("no timeout, zero or a negative timeout uses the default, clamped to the ceiling", async () => {
  const bash = setup({ timeoutDefaultS: 1, timeoutCeilingS: 30 });
  for (const timeout of [undefined, 0, -1]) {
    const t0 = Date.now();
    const r = await run(bash, { command: "sleep 5", timeout });
    assert.ok(Date.now() - t0 > 800 && Date.now() - t0 < 2500, `timeout ${timeout}`);
    assert.match(r.text, /exit: timeout after 1s$/);
  }
  const low = setup({ timeoutDefaultS: 60, timeoutCeilingS: 1 });
  assert.match((await run(low, { command: "sleep 5" })).text, /exit: timeout after 1s$/);
});

test("an aborted signal kills the group", async () => {
  const bash = setup();
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  const t0 = Date.now();
  const res = await bash.tool.execute("id", { command: "sleep 10" }, ac.signal, undefined, ctx);
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(res.content, [{ type: "text", text: "exit: aborted" }]);
});

test("output over the cap keeps head and tail and writes the full output to a file", async () => {
  const cap = 4096;
  const bash = setup({ outputCapBytes: cap });
  const r = await run(bash, { command: "head -c 10485760 /dev/zero | tr '\\0' a" });
  const lines = r.text.split("\n");
  const marker = lines.find((l) => l.startsWith("[... "));
  assert.ok(marker);
  assert.match(marker, /^\[\.\.\. 10481664 bytes omitted; full output \(10485760 bytes\): .*out-1\.log\]$/);
  assert.equal(lines.at(-1), "exit: 0");
  const kept = Buffer.byteLength(r.text) - Buffer.byteLength(marker) - Buffer.byteLength("\nexit: 0") - 2;
  assert.ok(kept <= cap, `kept ${kept}`);
  assert.equal(r.details.capped, true);
  assert.equal(statSync(String(r.details.outputPath)).size, 10_485_760);
});

test("detach returns at once with job id, PID and log path; the log grows; killAll stops it", async () => {
  const jobs = createJobs();
  const bash = setup({ jobs });
  const t0 = Date.now();
  const r = await run(bash, { command: "sleep 60", detach: true });
  assert.ok(Date.now() - t0 < 1000);
  assert.match(r.text, /^job j1 pid \d+ log .*job-j1\.log$/);
  assert.equal(r.details.jobId, "j1");
  const ticker = await run(bash, { command: "while true; do echo tick; sleep 0.1; done", detach: true });
  assert.equal(ticker.details.jobId, "j2");
  assert.equal(jobs.startedCount(), 2);
  assert.equal(jobs.running(), 2);
  await sleep(300);
  const size1 = statSync(String(ticker.details.log)).size;
  await sleep(300);
  assert.ok(statSync(String(ticker.details.log)).size > size1);
  jobs.killAll();
  jobs.killAll();
  assert.equal(jobs.running(), 0);
  await sleep(100);
  assert.equal(alive(Number(r.details.pid)), false);
  assert.equal(alive(Number(ticker.details.pid)), false);
});
