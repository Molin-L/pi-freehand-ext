import assert from "node:assert/strict";
import { test } from "node:test";
import { createMeter, type MeterInput, type MeterUsage } from "../../src/meter.ts";

function input(entries: MeterInput["entries"], usage?: MeterUsage, extra: Partial<MeterInput> = {}): MeterInput {
  return {
    entries, usage, contextWindow: 200_000, turn: 3,
    startedAt: 1_000, now: 1_000 + 192_000, jobsRunning: 1, ...extra,
  };
}

function entry(id: string, chars: number) {
  return { id, messages: ["x".repeat(Math.max(0, chars - 4))] }; // JSON adds ["..."] = 4 chars
}

// The FreeHand status line (paper App. B), then jobs, the largest entries and an overflow note.
const LINE = /^\[harness\] turn \d+ \| context \S+\/\S+ tokens \| total in \S+ \(cached \S+\) out \S+ \| \$\d+\.\d\d \| \d+\.\d min elapsed \| jobs \d+( \| largest \S+ \S+(, \S+ \S+)*)?( \| overflow (compact|fail))?$/;

test("a 5-entry top list renders as the status line within 120 tokens", () => {
  const meter = createMeter({ topN: 5 });
  const entries = Array.from({ length: 8 }, (_, i) => entry(`entry-${String(i).padStart(4, "0")}abcd`, 4_000 * (i + 1) + 123));
  const usage = { input: 1_000, output: 200, cacheRead: 99_000, cacheWrite: 5_000, cost: 12.3456 };
  const r = meter.measure(input(entries, usage, { overflow: "compact" }));
  assert.equal(r.top.length, 5);
  assert.deepEqual(r.top.map((e) => e.id), ["entry-0007abcd", "entry-0006abcd", "entry-0005abcd", "entry-0004abcd", "entry-0003abcd"]);
  const text = meter.render(r);
  assert.match(text, LINE);
  assert.ok(Math.ceil(text.length / 4) <= 120, `${text.length} chars`);
  assert.ok(text.startsWith("[harness] turn 3 | context 36.2k/200.0k tokens | total in 105.0k (cached 99.0k) out 200 | $12.35 | 3.2 min elapsed | jobs 1 | largest entry-0007abcd 8.0k, "), text);
  assert.ok(text.endsWith(" | overflow compact"));
  const empty = meter.render({ ...r, top: [], overflow: undefined });
  assert.match(empty, LINE);
  assert.ok(empty.endsWith("| jobs 1"), empty); // no dangling label when no entry is listed
  assert.ok(!meter.render({ ...r, overflow: undefined }).includes("overflow"));
});

test("entry sizes are cached by id; forget(id) re-measures", () => {
  const meter = createMeter({ topN: 5 });
  let calls = 0;
  const counted = { toJSON: () => { calls++; return "abcdefgh"; } };
  const entries = [{ id: "a", messages: [counted] }, entry("b", 40)];
  const first = meter.measure(input(entries));
  assert.equal(calls, 1);
  assert.equal(first.used, Math.ceil('["abcdefgh"]'.length / 4) + 10);
  meter.measure(input(entries));
  assert.equal(calls, 1);
  meter.forget("a");
  meter.measure(input(entries));
  assert.equal(calls, 2);
});

test("cost and cached share accumulate from assistant usage across turns", () => {
  const meter = createMeter({ topN: 5 });
  const e = [entry("a", 40)];
  const r1 = meter.measure(input(e, { input: 100, output: 50, cacheRead: 0, cacheWrite: 900, cost: 0.5 }));
  assert.equal(r1.cachedPct, 0);
  assert.equal(r1.cost, 0.5);
  const r2 = meter.measure(input(e, undefined));
  assert.equal(r2.cost, 0.5);
  const r3 = meter.measure(input(e, { input: 100, output: 50, cacheRead: 1_000, cacheWrite: 0, cost: 0.25 }));
  // cacheRead 1000 / (input 200 + cacheRead 1000 + cacheWrite 900) = 47.6%
  assert.equal(r3.cachedPct, 48);
  assert.equal(r3.cost, 0.75);
  assert.equal(createMeter({ topN: 5 }).measure(input(e)).cachedPct, 0);
});

test("measure() on 1,000 entries takes under 5 ms after the first call (median of 20)", () => {
  const meter = createMeter({ topN: 5 });
  const entries = Array.from({ length: 1_000 }, (_, i) => ({
    id: `e${i}`, messages: [{ role: "toolResult", content: [{ type: "text", text: "y".repeat(200 + (i % 50) * 37) }] }],
  }));
  meter.measure(input(entries));
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t = performance.now();
    meter.measure(input(entries, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, cost: 0 }));
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const median = (times[9]! + times[10]!) / 2;
  assert.ok(median < 5, `median ${median.toFixed(3)} ms`);
});
