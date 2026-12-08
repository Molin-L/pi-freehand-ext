import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { buildReport, decide, formatReport, loadRuns, parseResults, readRunLog, readSession, type Row } from "../../scripts/ab-report.ts";

const root = join(import.meta.dirname, "..", "..");
const dir = join(root, "test", "fixtures", "ab");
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

const report = () => buildReport(loadRuns(parseResults(results)));
const find = (rows: Row[], model: string, arm: "A" | "B") => rows.find((r) => r.model === model && r.arm === arm)!;

test("a model that meets the rule adopts B; one that loses pass rate keeps A", () => {
  const { all } = report();
  const fa = find(all.rows, "frontier-1", "A");
  const fb = find(all.rows, "frontier-1", "B");
  assert.equal(fa.pass_rate, 100);
  close(fa.cost_usd, 0.1);
  assert.equal(fa.wall_s, 90);
  close(fa.cache_hit_rate, 6000 / 9000);
  assert.equal(fa.edits, null);
  close(fb.cost_usd, 0.06);
  assert.equal(fb.edits, 1.5);
  assert.equal(fb.edit_tokens_removed, 300);
  assert.equal(fb.overflows, 0);
  assert.deepEqual(all.decisions.map((d) => [d.model, d.decision]), [["control-1", "keep A"], ["frontier-1", "adopt B"]]);
});

test("a run with a slash-command mode change is excluded and counted", () => {
  const r = report();
  assert.equal(r.excluded_mode_change, 1);
  assert.equal(find(r.all.rows, "frontier-1", "B").runs, 2); // the excluded failing $1.00 run would make frontier-1 keep A
  assert.match(formatReport(r), /^excluded \(mode change\): 1$/m);
});

test("runs with an overflow event are left out of the second table", () => {
  const { all, no_overflow } = report();
  const b = find(all.rows, "control-1", "B");
  assert.equal(b.runs, 2);
  assert.equal(b.overflows, 0.5);
  assert.equal(find(no_overflow.rows, "control-1", "B").runs, 1);
  assert.equal(no_overflow.decisions.find((d) => d.model === "control-1")!.decision, "adopt B");
  const text = formatReport(report());
  assert.ok(text.indexOf("All runs") < text.indexOf("Runs without an overflow event"));
  assert.equal(text.match(/^decision control-1: /gm)!.length, 2);
});

test("decision rule boundaries: exactly 2 points lower and exactly 0.8 x cost adopt B", () => {
  const r = (arm: "A" | "B", pass_rate: number, cost_usd: number): Row => ({ model: "m", arm, runs: 3, pass_rate, cost_usd, wall_s: 0,
    cache_hit_rate: 0, edits: null, edit_tokens_removed: null, overflows: null, timeouts: null, jobs_started: null });
  assert.equal(decide("m", r("A", 90, 1), r("B", 88, 0.8)).decision, "adopt B");
  assert.equal(decide("m", r("A", 90, 1), r("B", 87.9, 0.8)).decision, "keep A");
  assert.equal(decide("m", r("A", 90, 1), r("B", 90, 0.81)).decision, "keep A");
  assert.equal(decide("m", r("A", 90, 1), undefined).decision, "keep A");
});

test("CLI prints the table, and --json prints the same data", () => {
  const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/ab-report.ts", "--results", results, ...args], { cwd: root, encoding: "utf8" });
  assert.equal(run(), formatReport(report()));
  assert.deepEqual(JSON.parse(run("--json")), JSON.parse(JSON.stringify(report())));
});
