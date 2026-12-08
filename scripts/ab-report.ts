// M3 A/B report (D27, D30, D36): reads the task-results JSONL, the pi session
// files and the run logs, and prints the PRD metrics table and decision per model.
// Dev-only: not in the npm package and not counted in the src line budget.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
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
