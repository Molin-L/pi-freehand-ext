// Freehand mode wiring (FR-1..FR-12). Inert while the mode is off (D17):
// load registers only the flag, the command and handlers that return undefined.
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ProjectedSessionEntry, SessionBoundaryDraft } from "@earendil-works/pi-coding-agent";
import { createBashTool, createJobs, type Jobs } from "./bash.ts";
import { createEditTool } from "./edits.ts";
import { loadConfig, renderPrompt, resolveMode, type LoadedConfig, type ModeSource } from "./config.ts";
import { createRunLog, type RunLog } from "./log.ts";
import { createMeter, type Meter } from "./meter.ts";

type Mode = "on" | "off";

export default function freehand(pi: ExtensionAPI): void {
  let cfg: LoadedConfig | undefined;
  let mode: Mode = "off";
  let jobs: Jobs | undefined;
  let bash: ReturnType<typeof createBashTool> | undefined;
  let edits: ReturnType<typeof createEditTool> | undefined;
  let entries: ProjectedSessionEntry[] = []; // latest turn_end context, read by context_edit
  let overflows = 0; // overflow records since the last turn record
  let overflow: "compact" | "fail" | undefined; // shown in the next meter
  let seen = { timeouts: 0, jobs: 0 }; // bash counters at the last turn record
  let saved: string[] | undefined;
  let runLog: RunLog | undefined;
  let meter: Meter | undefined;
  let sessionId = "";
  let turn = 0;
  let startedAt = 0;

  const killJobs = () => jobs?.killAll();

  function record(from: Mode, to: Mode, source: ModeSource): void {
    runLog?.append({ type: "mode", ts: new Date().toISOString(), session_id: sessionId, turn, from, to, source });
  }

  function enable(ctx: ExtensionContext): void {
    if (!cfg) return;
    if (mode !== "on") saved = pi.getActiveTools(); // before our registerTool calls
    if (!jobs) {
      // D12, D17: our bash is registered the first time the mode turns on, and stays (D7).
      const created = createJobs();
      jobs = created;
      const id = sessionId;
      bash = createBashTool({
        timeoutDefaultS: cfg.timeout_default_s, timeoutCeilingS: cfg.timeout_ceiling_s, outputCapBytes: cfg.output_cap_bytes,
        outDir: () => join(tmpdir(), "freehand", id), jobs: created,
      });
      pi.registerTool(bash.tool);
      // D13, D20: the M0 spike showed replace on an assistant entry with tool calls breaks pairing.
      edits = createEditTool({ getEntries: () => entries, replaceAssistantWithToolCalls: false });
      pi.registerTool(edits.tool);
      process.once("exit", killJobs); // D21
    }
    pi.setActiveTools(["bash", "context_edit"]); // D4
    if (!runLog) {
      // D22: session folder, or log_path; no file and one notice when neither exists.
      const file = ctx.sessionManager.getSessionFile();
      const logDir = cfg.log_path ?? (file ? dirname(file) : null);
      if (logDir === null) ctx.ui.notify("freehand: no session file and no log_path; run log not written", "warning");
      runLog = createRunLog({ logDir, sessionId });
    }
    meter ??= createMeter({ topN: cfg.meter_top_n });
    if (startedAt === 0) startedAt = Date.now();
    mode = "on";
  }

  function disable(): void {
    if (mode === "on" && saved) pi.setActiveTools(saved); // bash stays registered (D7)
    mode = "off";
  }

  pi.registerFlag("freehand", { type: "string", description: "on|off" });

  pi.registerCommand("freehand", {
    description: "Freehand mode: on | off | status",
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === "status" || arg === "") {
        ctx.ui.notify(`freehand: ${mode}`, "info");
        return;
      }
      if (arg !== "on" && arg !== "off") {
        ctx.ui.notify(`freehand: expected on, off or status, got ${JSON.stringify(arg)}`, "error");
        return;
      }
      if (!cfg || arg === mode) return;
      const from = mode;
      if (arg === "on") enable(ctx);
      else disable();
      record(from, arg, "command");
    },
  });

  pi.on("session_start", (_event, ctx) => {
    sessionId = ctx.sessionManager.getSessionId();
    const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    cfg = loadConfig({ cwd: ctx.cwd, agentDir, piSettings: pi.getSettings() });
    const flag = pi.getFlag("freehand");
    const r = resolveMode({ flag: typeof flag === "string" ? flag : undefined, project: cfg.mode_layers.project, global: cfg.mode_layers.global });
    if (r.mode === "on") {
      enable(ctx);
      record("off", "on", r.source);
    } else disable();
    return undefined;
  });

  pi.on("before_agent_start", (_event, ctx) => {
    if (mode !== "on" || !cfg) return undefined;
    return { systemPrompt: renderPrompt(cfg, { cwd: ctx.cwd }) }; // D16
  });

  pi.on("turn_end", (event, ctx) => {
    if (mode !== "on" || !meter || !jobs || !bash || !edits) return undefined;
    turn += 1;
    const queued = edits.drain(); // D13: drafts apply from the next request
    // pi commits the drafts after turn_end returns; project them now, as edits.ts does,
    // so the next context_edit and this meter see the edited context (latest draft wins).
    const latest = new Map(queued.drafts.map((d) => [d.targetId, d.replacement]));
    entries = event.context.contextEntries.map((e) => {
      const r = latest.get(e.sourceEntry.id);
      if (r === undefined) return e;
      const base = e.messages[0] ?? (e.sourceEntry as unknown as { message?: object }).message ?? { role: "custom" };
      return { ...e, messages: (r === null ? [] : [{ ...base, content: r.content }]) as ProjectedSessionEntry["messages"] };
    });
    for (const id of latest.keys()) meter.forget(id);
    const msg = event.message;
    const usage = msg.role === "assistant"
      ? { input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, cacheWrite: msg.usage.cacheWrite, cost: msg.usage.cost.total }
      : undefined;
    const reading = meter.measure({
      entries: entries.filter((e) => e.messages.length > 0).map((e) => ({ id: e.sourceEntry.id, messages: e.messages })),
      usage, contextWindow: ctx.model?.contextWindow ?? 0, turn, startedAt, now: Date.now(), jobsRunning: jobs.running(), overflow,
    });
    for (const id of latest.keys()) meter.forget(id); // re-measure pi's committed projection next turn
    const now = { timeouts: bash.timeoutCount(), jobs: jobs.startedCount() };
    runLog?.append({ // D36
      type: "turn", ts: new Date().toISOString(), session_id: sessionId, turn,
      provider: ctx.model?.provider ?? "", model: ctx.model?.id ?? "",
      input_tokens: usage?.input ?? 0, output_tokens: usage?.output ?? 0, cached_tokens: usage?.cacheRead ?? 0,
      cache_write_tokens: usage?.cacheWrite ?? 0, cost_usd: usage?.cost ?? 0, context_tokens: reading.used,
      edits: queued.count, edit_tokens_removed: queued.tokensRemoved, timeouts: now.timeouts - seen.timeouts,
      jobs_started: now.jobs - seen.jobs, jobs_running: reading.jobs, overflows,
    });
    seen = now;
    overflows = 0;
    // D18: one custom_message at the end, once per turn with tool results; edits go before it.
    const out: SessionBoundaryDraft[] = [...queued.drafts];
    if (event.toolResults.length > 0) {
      out.push({ type: "custom_message", customType: "freehand-meter", content: meter.render(reading), display: true });
      overflow = undefined;
    }
    return out.length > 0 ? { entries: out } : undefined;
  });

  pi.on("session_before_compact", (event, ctx) => {
    if (mode !== "on" || !cfg || event.reason === "manual") return undefined; // D15
    if (event.reason === "threshold") return { cancel: true };
    const policy = cfg.overflow_policy;
    runLog?.append({ type: "overflow", ts: new Date().toISOString(), session_id: sessionId, turn, policy });
    overflows += 1;
    overflow = policy;
    if (policy === "compact") return undefined; // pi compacts once (D8)
    const msg = "freehand: context overflow with overflow_policy fail; stopping the run";
    ctx.ui.notify(msg, "error");
    process.exitCode = 1; // the overflow record above is already written (appendFileSync)
    if (ctx.mode === "tui" || ctx.mode === "rpc") ctx.shutdown();
    else { // print and json modes bind no shutdown handler, so ctx.shutdown() does nothing there
      killJobs();
      process.stderr.write(`${msg}\n`);
      process.exit(1);
    }
    return { cancel: true };
  });

  pi.on("session_shutdown", () => {
    killJobs(); // D21, idempotent
    return undefined;
  });
}
