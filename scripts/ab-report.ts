// M3 A/B report (D27, D30, D36): reads the task-results JSONL, the pi session
// files and the run logs, and prints the PRD metrics table and decision per model.
// Dev-only: not in the npm package and not counted in the src line budget.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ModeRecord, OverflowRecord, TurnRecord } from "../src/log.ts";

// ---- Readers (F9.T1) ----

export type Arm = "A" | "B";
// One line per run in the results JSONL (D30). Relative paths resolve against the results file's directory.
export type ResultLine = { task: string; model: string; arm: Arm; repeat: number; pass: boolean; session_file: string; run_log?: string };

export type SessionMetrics = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; wallMs: number };
export type RunLogMetrics = { edits: number; editTokensRemoved: number; timeouts: number; jobsStarted: number; overflows: number; modeChange: boolean };

function readJsonl(path: string): unknown[] {
  return readFileSync(path, "utf8").split("\n").map((l) => l.trim()).filter((l) => l !== "").map((line, i) => {
    try {
      return JSON.parse(line) as unknown;
    } catch (err) {
      throw new Error(`${path}:${i + 1}: invalid JSON: ${(err as Error).message}`);
    }
  });
}

export function parseResults(path: string): ResultLine[] {
  const base = dirname(resolve(path));
  return readJsonl(path).map((raw, i) => {
    const r = raw as Partial<ResultLine>;
    const where = `${path}: line ${i + 1}`;
    if (typeof r.task !== "string" || typeof r.model !== "string") throw new Error(`${where}: task and model must be strings`);
    if (r.arm !== "A" && r.arm !== "B") throw new Error(`${where}: arm must be "A" or "B"`);
    if (typeof r.repeat !== "number") throw new Error(`${where}: repeat must be a number`);
    if (typeof r.pass !== "boolean") throw new Error(`${where}: pass must be a boolean`);
    if (typeof r.session_file !== "string") throw new Error(`${where}: session_file must be a string`);
    if (r.run_log !== undefined && typeof r.run_log !== "string") throw new Error(`${where}: run_log must be a string`);
    return {
      task: r.task, model: r.model, arm: r.arm, repeat: r.repeat, pass: r.pass,
      session_file: resolve(base, r.session_file),
      ...(r.run_log === undefined ? {} : { run_log: resolve(base, r.run_log) }),
    };
  });
}

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
type SessionLine = { type?: string; timestamp?: string; usage?: Usage; message?: { role?: string; timestamp?: number; usage?: Usage } };

// Sums assistant message `usage` and `usage` entries; wall time = last assistant message - first user message.
export function readSession(path: string): SessionMetrics {
  const m: SessionMetrics = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, wallMs: 0 };
  const add = (u: Usage | undefined) => {
    if (!u) return;
    m.input += u.input ?? 0;
    m.output += u.output ?? 0;
    m.cacheRead += u.cacheRead ?? 0;
    m.cacheWrite += u.cacheWrite ?? 0;
    m.cost += u.cost?.total ?? 0;
  };
  let firstUser: number | undefined;
  let lastAssistant: number | undefined;
  for (const raw of readJsonl(path)) {
    const e = raw as SessionLine;
    if (e.type === "usage") add(e.usage);
    if (e.type !== "message" || !e.message) continue;
    const ts = typeof e.message.timestamp === "number" ? e.message.timestamp : Date.parse(e.timestamp ?? "");
    if (e.message.role === "user" && firstUser === undefined) firstUser = ts;
    if (e.message.role === "assistant") {
      add(e.message.usage);
      lastAssistant = ts;
    }
  }
  if (firstUser !== undefined && lastAssistant !== undefined && Number.isFinite(lastAssistant - firstUser)) {
    m.wallMs = lastAssistant - firstUser;
  }
  return m;
}

// Arm-B-only fields from the run log (D36).
export function readRunLog(path: string): RunLogMetrics {
  const m: RunLogMetrics = { edits: 0, editTokensRemoved: 0, timeouts: 0, jobsStarted: 0, overflows: 0, modeChange: false };
  for (const raw of readJsonl(path)) {
    const rec = raw as TurnRecord | ModeRecord | OverflowRecord;
    if (rec.type === "turn") {
      m.edits += rec.edits;
      m.editTokensRemoved += rec.edit_tokens_removed;
      m.timeouts += rec.timeouts;
      m.jobsStarted += rec.jobs_started;
    } else if (rec.type === "overflow") {
      m.overflows += 1;
    } else if (rec.type === "mode" && rec.source === "command") {
      m.modeChange = true;
    }
  }
  return m;
}

// ---- Report (F9.T2) ----

export type Run = ResultLine & { session: SessionMetrics; log: RunLogMetrics | null };
export type Row = {
  model: string; arm: Arm; runs: number;
  pass_rate: number; cost_usd: number; wall_s: number; cache_hit_rate: number;
  // Arm B only (run log); null for arm A.
  edits: number | null; edit_tokens_removed: number | null; overflows: number | null; timeouts: number | null; jobs_started: number | null;
};
export type Decision = { model: string; decision: "adopt B" | "keep A"; reason: string };
export type Table = { rows: Row[]; decisions: Decision[] };
export type Report = { excluded_mode_change: number; all: Table; no_overflow: Table };

// Arm B needs its run log for the arm-B fields and the mode-change check; arm A reads one if given.
export function loadRuns(results: ResultLine[]): Run[] {
  return results.map((r) => {
    if (r.arm === "B" && r.run_log === undefined) throw new Error(`run ${r.model}/${r.task}/B/${r.repeat}: arm B needs run_log`);
    return { ...r, session: readSession(r.session_file), log: r.run_log === undefined ? null : readRunLog(r.run_log) };
  });
}

const mean = (xs: number[]) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);

function row(model: string, arm: Arm, runs: Run[]): Row {
  const sum = (f: (r: Run) => number) => runs.reduce((a, r) => a + f(r), 0);
  const prompt = sum((r) => r.session.input + r.session.cacheRead + r.session.cacheWrite);
  const logMean = (f: (l: RunLogMetrics) => number) => (arm === "B" ? mean(runs.map((r) => f(r.log!))) : null);
  return {
    model, arm, runs: runs.length,
    pass_rate: (100 * runs.filter((r) => r.pass).length) / runs.length,
    cost_usd: mean(runs.map((r) => r.session.cost)),
    wall_s: mean(runs.map((r) => r.session.wallMs / 1000)),
    cache_hit_rate: prompt === 0 ? 0 : sum((r) => r.session.cacheRead) / prompt,
    edits: logMean((l) => l.edits),
    edit_tokens_removed: logMean((l) => l.editTokensRemoved),
    overflows: logMean((l) => l.overflows),
    timeouts: logMean((l) => l.timeouts),
    jobs_started: logMean((l) => l.jobsStarted),
  };
}

const EPS = 1e-9; // float slack so that exact boundary values (2 points, 0.8 x) meet the rule

// PRD decision rule: adopt B if its pass rate is not lower than A by more than 2 points and its cost is at most 0.8 x A.
// A model without both arms does not meet the rule.
export function decide(model: string, a: Row | undefined, b: Row | undefined): Decision {
  if (!a || !b) return { model, decision: "keep A", reason: `no runs in arm ${a ? "B" : "A"}` };
  const passOk = b.pass_rate >= a.pass_rate - 2 - EPS;
  const costOk = b.cost_usd <= 0.8 * a.cost_usd + EPS;
  const ratio = a.cost_usd === 0 ? "n/a" : (b.cost_usd / a.cost_usd).toFixed(2);
  const reason = `pass ${b.pass_rate.toFixed(1)} vs ${a.pass_rate.toFixed(1)}, cost ${b.cost_usd.toFixed(4)} vs ${a.cost_usd.toFixed(4)} = ${ratio} x A`;
  return { model, decision: passOk && costOk ? "adopt B" : "keep A", reason };
}

export function table(runs: Run[]): Table {
  const models = [...new Set(runs.map((r) => r.model))].sort();
  const rows: Row[] = [];
  const decisions: Decision[] = [];
  for (const model of models) {
    const arm = (x: Arm) => {
      const rs = runs.filter((r) => r.model === model && r.arm === x);
      return rs.length === 0 ? undefined : row(model, x, rs);
    };
    const a = arm("A");
    const b = arm("B");
    if (a) rows.push(a);
    if (b) rows.push(b);
    decisions.push(decide(model, a, b));
  }
  return { rows, decisions };
}

export function buildReport(runs: Run[]): Report {
  const valid = runs.filter((r) => !r.log?.modeChange);
  return {
    excluded_mode_change: runs.length - valid.length,
    all: table(valid),
    no_overflow: table(valid.filter((r) => (r.log?.overflows ?? 0) === 0)),
  };
}

const COLUMNS: Array<[string, (r: Row) => string]> = [
  ["model", (r) => r.model],
  ["arm", (r) => r.arm],
  ["runs", (r) => String(r.runs)],
  ["pass %", (r) => r.pass_rate.toFixed(1)],
  ["cost $/task", (r) => r.cost_usd.toFixed(4)],
  ["wall s", (r) => r.wall_s.toFixed(1)],
  ["cache hit", (r) => `${(100 * r.cache_hit_rate).toFixed(1)}%`],
  ["edits/task", (r) => (r.edits === null ? "-" : r.edits.toFixed(2))],
  ["removed tok/task", (r) => (r.edit_tokens_removed === null ? "-" : r.edit_tokens_removed.toFixed(0))],
  ["overflows/task", (r) => (r.overflows === null ? "-" : r.overflows.toFixed(2))],
];

function formatTable(title: string, t: Table): string {
  const cells = [COLUMNS.map(([h]) => h), ...t.rows.map((r) => COLUMNS.map(([, f]) => f(r)))];
  const widths = COLUMNS.map((_, i) => Math.max(...cells.map((c) => c[i]!.length)));
  const lines = cells.map((c) => c.map((v, i) => v.padEnd(widths[i]!)).join("  ").trimEnd());
  lines.splice(1, 0, widths.map((w) => "-".repeat(w)).join("  "));
  const decisions = t.decisions.map((d) => `decision ${d.model}: ${d.decision} (${d.reason})`);
  return [title, "", ...lines, "", ...decisions].join("\n");
}

export function formatReport(r: Report): string {
  return [
    `excluded (mode change): ${r.excluded_mode_change}`,
    "",
    formatTable("All runs", r.all),
    "",
    formatTable("Runs without an overflow event", r.no_overflow),
    "",
  ].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { results: { type: "string" }, json: { type: "boolean", default: false } } });
  if (values.results === undefined) {
    console.error("usage: node scripts/ab-report.ts --results <results.jsonl> [--json]");
    process.exit(2);
  }
  const report = buildReport(loadRuns(parseResults(values.results)));
  process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
}
