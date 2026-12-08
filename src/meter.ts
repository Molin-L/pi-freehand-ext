// Meter (FR-6, D19, D35): entry sizes are chars/4, memoized per entry id;
// cost and cached share accumulate from assistant `usage` across turns.

export interface MeterUsage { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }

export interface MeterInput {
  entries: { id: string; messages: unknown[] }[];
  usage: MeterUsage | undefined;
  contextWindow: number; turn: number; startedAt: number; now: number; jobsRunning: number;
  overflow?: "compact" | "fail";
}

export interface MeterReading {
  used: number; window: number; cachedPct: number; cost: number;
  elapsedMs: number; turn: number; jobs: number;
  top: { id: string; tokens: number }[];
  overflow?: "compact" | "fail";
}

export interface Meter {
  measure(input: MeterInput): MeterReading;
  render(r: MeterReading): string;
  forget(id: string): void;
}

function formatTokens(n: number): string {
  return n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`;
}

function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  return m > 0 ? `${m}m${String(sec).padStart(2, "0")}s` : `${sec}s`;
}

export function createMeter(opts: { topN: number }): Meter {
  const sizes = new Map<string, number>();
  const totals = { input: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

  function size(id: string, messages: unknown[]): number {
    let n = sizes.get(id);
    if (n === undefined) {
      n = Math.ceil(JSON.stringify(messages).length / 4);
      sizes.set(id, n);
    }
    return n;
  }

  return {
    measure(input) {
      if (input.usage) {
        totals.input += input.usage.input;
        totals.cacheRead += input.usage.cacheRead;
        totals.cacheWrite += input.usage.cacheWrite;
        totals.cost += input.usage.cost;
      }
      let used = 0;
      const all = input.entries.map((e) => {
        const tokens = size(e.id, e.messages);
        used += tokens;
        return { id: e.id, tokens };
      });
      const prompt = totals.input + totals.cacheRead + totals.cacheWrite;
      return {
        used,
        window: input.contextWindow,
        cachedPct: prompt > 0 ? Math.round((totals.cacheRead / prompt) * 100) : 0,
        cost: totals.cost,
        elapsedMs: input.now - input.startedAt,
        turn: input.turn,
        jobs: input.jobsRunning,
        top: all.sort((a, b) => b.tokens - a.tokens).slice(0, opts.topN),
        overflow: input.overflow,
      };
    },
    render(r) {
      const top = r.top.map((e) => `${e.id} ${formatTokens(e.tokens)}`).join(", ");
      const parts = [
        `[meter] ctx ${formatTokens(r.used)}/${formatTokens(r.window)}`,
        `cached ${r.cachedPct}%`,
        `$${r.cost.toFixed(2)}`,
        formatElapsed(r.elapsedMs),
        `turn ${r.turn}`,
        `jobs ${r.jobs}`,
        `top ${top}`,
      ];
      if (r.overflow) parts.push(`overflow ${r.overflow}`);
      return parts.join(" · ");
    },
    forget(id) {
      sizes.delete(id);
    },
  };
}
