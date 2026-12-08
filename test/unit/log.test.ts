import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRunLog, type ModeRecord, type OverflowRecord, type TurnRecord } from "../../src/log.ts";

const base = { ts: "2026-12-08T00:00:00.000Z", session_id: "s1", turn: 3 };
const turn: TurnRecord = {
  type: "turn", ...base, provider: "anthropic", model: "claude-opus-5-5",
  input_tokens: 100, output_tokens: 20, cached_tokens: 80, cache_write_tokens: 10,
  cost_usd: 0.01, context_tokens: 1200, edits: 1, edit_tokens_removed: 300,
  timeouts: 0, jobs_started: 1, jobs_running: 1, overflows: 1,
};
const mode: ModeRecord = { type: "mode", ...base, from: "off", to: "on", source: "command" };
const overflow: OverflowRecord = { type: "overflow", ...base, policy: "compact" };

const TURN_KEYS = ["type", "ts", "session_id", "turn", "provider", "model", "input_tokens", "output_tokens", "cached_tokens",
  "cache_write_tokens", "cost_usd", "context_tokens", "edits", "edit_tokens_removed", "timeouts", "jobs_started", "jobs_running", "overflows"];

test("appends one valid JSON line per call, creating the directory", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "freehand-log-")), "nested", "logs");
  const log = createRunLog({ logDir: dir, sessionId: "s1" });
  assert.equal(log.path, join(dir, "s1.freehand.jsonl"));
  log.append(turn);
  log.append(mode);
  log.append(overflow);
  const lines = readFileSync(log.path!, "utf8").split("\n");
  assert.equal(lines.pop(), "");
  assert.equal(lines.length, 3);
  const [t, m, o] = lines.map((l) => JSON.parse(l));
  assert.deepEqual(Object.keys(t).sort(), [...TURN_KEYS].sort());
  assert.deepEqual(t, turn);
  assert.deepEqual(Object.keys(m).sort(), ["from", "session_id", "source", "to", "ts", "turn", "type"]);
  assert.deepEqual(m, mode);
  assert.deepEqual(Object.keys(o).sort(), ["policy", "session_id", "ts", "turn", "type"]);
  assert.deepEqual(o, overflow);
});

test("no file is written when logDir is null", () => {
  const log = createRunLog({ logDir: null, sessionId: "s1" });
  assert.equal(log.path, null);
  log.append(turn);
  assert.equal(existsSync(join(process.cwd(), "s1.freehand.jsonl")), false);
});
