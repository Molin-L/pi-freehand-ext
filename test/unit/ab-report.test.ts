import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { parseResults, readRunLog, readSession } from "../../scripts/ab-report.ts";

const dir = join(import.meta.dirname, "..", "fixtures", "ab");
const results = join(dir, "results.jsonl");

const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("parseResults reads one run per line and resolves paths against the results file", () => {
  const runs = parseResults(results);
  assert.equal(runs.length, 9);
  const first = runs[0]!;
  assert.deepEqual({ ...first, session_file: undefined }, { task: "t1", model: "frontier-1", arm: "A", repeat: 1, pass: true, session_file: undefined });
  assert.equal(first.session_file, join(dir, "sessions", "f-a-t1-1.jsonl"));
  assert.equal(first.run_log, undefined);
  assert.equal(runs[2]!.run_log, join(dir, "logs", "f-b-t1-1.freehand.jsonl"));
});

test("readSession sums assistant usage and usage entries, and measures wall time", () => {
  const s = readSession(join(dir, "sessions", "f-b-t1-1.jsonl"));
  assert.deepEqual({ ...s, cost: 0 }, { input: 2000, output: 200, cacheRead: 6000, cacheWrite: 2000, cost: 0, wallMs: 40_000 });
  close(s.cost, 0.06); // 0.03 + 0.02 assistant, 0.01 cache_warm usage entry
});

test("readRunLog sums turn records, counts overflows and detects a slash-command mode change", () => {
  assert.deepEqual(readRunLog(join(dir, "logs", "f-b-t2-1.freehand.jsonl")),
    { edits: 2, editTokensRemoved: 300, timeouts: 2, jobsStarted: 2, overflows: 0, modeChange: false });
  assert.equal(readRunLog(join(dir, "logs", "c-b-t2-1.freehand.jsonl")).overflows, 1);
  assert.equal(readRunLog(join(dir, "logs", "f-b-t1-2.freehand.jsonl")).modeChange, true);
  assert.equal(readRunLog(join(dir, "logs", "c-b-t1-1.freehand.jsonl")).modeChange, false); // source "project" is not a change
});
