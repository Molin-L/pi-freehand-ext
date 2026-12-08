// Meter (FR-6, D19): entry sizes are chars/4, memoized per entry id;
// token totals, cached tokens and cost accumulate from assistant `usage` across turns.

export interface MeterUsage { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }

export interface MeterInput {
  entries: { id: string; messages: unknown[] }[];
  usage: MeterUsage | undefined;
  contextWindow: number; turn: number; startedAt: number; now: number; jobsRunning: number;
  overflow?: "compact" | "fail";
}

export interface MeterReading {
  used: number; window: number; cachedPct: number; cost: number;
  totalIn: number; cachedIn: number; totalOut: number;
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
  if (n < 1000) return String(n);
  return n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(2)}M`;
}

export function createMeter(opts: { topN: number }): Meter {
  const sizes = new Map<string, number>();
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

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
        totals.output += input.usage.output;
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
        totalIn: prompt, cachedIn: totals.cacheRead, totalOut: totals.output,
        elapsedMs: input.now - input.startedAt,
        turn: input.turn,
        jobs: input.jobsRunning,
        top: all.sort((a, b) => b.tokens - a.tokens).slice(0, opts.topN),
        overflow: input.overflow,
      };
    },
    // The FreeHand status line (paper App. B), then our jobs count and entry ids.
    render(r) {
      const parts = [
        `[harness] turn ${r.turn}`,
        `context ${formatTokens(r.used)}/${formatTokens(r.window)} tokens`,
        `total in ${formatTokens(r.totalIn)} (cached ${formatTokens(r.cachedIn)}) out ${formatTokens(r.totalOut)}`,
        `$${r.cost.toFixed(2)}`,
        `${(Math.max(0, r.elapsedMs) / 60000).toFixed(1)} min elapsed`,
        `jobs ${r.jobs}`,
      ];
      if (r.top.length) parts.push(`largest ${r.top.map((e) => `${e.id} ${formatTokens(e.tokens)}`).join(", ")}`);
      if (r.overflow) parts.push(`overflow ${r.overflow}`);
      return parts.join(" | ");
    },
    forget(id) {
      sizes.delete(id);
    },
  };
}
