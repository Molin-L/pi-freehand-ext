import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// Run log record schema (D36). ts is an ISO 8601 timestamp.
type Base = { ts: string; session_id: string; turn: number };
export type TurnRecord = Base & {
  type: "turn"; provider: string; model: string;
  input_tokens: number; output_tokens: number; cached_tokens: number; cache_write_tokens: number;
  cost_usd: number; context_tokens: number; edits: number; edit_tokens_removed: number;
  timeouts: number; jobs_started: number; jobs_running: number; overflows: number;
};
export type ModeRecord = Base & {
  type: "mode"; from: "on" | "off"; to: "on" | "off";
  source: "command" | "flag" | "project" | "global" | "default";
};
export type OverflowRecord = Base & { type: "overflow"; policy: "compact" | "fail" };
export type RunLog = { path: string | null; append(rec: TurnRecord | ModeRecord | OverflowRecord): void };

// One JSON line per record in <logDir>/<sessionId>.freehand.jsonl (D22); no file when logDir is null.
export function createRunLog(opts: { logDir: string | null; sessionId: string }): RunLog {
  if (opts.logDir === null) return { path: null, append() {} };
  const dir = opts.logDir;
  const path = join(dir, `${opts.sessionId}.freehand.jsonl`);
  return {
    path,
    append(rec) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(path, `${JSON.stringify(rec)}\n`);
    },
  };
}
