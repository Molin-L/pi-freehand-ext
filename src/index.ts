// Freehand mode wiring (FR-1..FR-6, FR-11). Inert while the mode is off (D17):
// load registers only the flag, the command and handlers that return undefined.
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createBashTool, createJobs, type Jobs } from "./bash.ts";
import { loadConfig, renderPrompt, resolveMode, type LoadedConfig, type ModeSource } from "./config.ts";
import { createRunLog, type RunLog } from "./log.ts";
import { createMeter, type Meter } from "./meter.ts";

type Mode = "on" | "off";

export default function freehand(pi: ExtensionAPI): void {
  let cfg: LoadedConfig | undefined;
  let mode: Mode = "off";
  let jobs: Jobs | undefined;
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
    if (!jobs) {
      // D12, D17: our bash is registered the first time the mode turns on, and stays (D7).
      const created = createJobs();
      jobs = created;
      const id = sessionId;
      pi.registerTool(createBashTool({
        timeoutCeilingS: cfg.timeout_ceiling_s, outputCapBytes: cfg.output_cap_bytes,
        outDir: () => join(tmpdir(), "freehand", id), jobs: created,
      }).tool);
      process.once("exit", killJobs); // D21
    }
    if (mode !== "on") saved = pi.getActiveTools();
    pi.setActiveTools(["bash"]); // D4; F11 adds context_edit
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
    if (mode !== "on" || !meter || !jobs) return undefined;
    turn += 1;
    const msg = event.message;
    const usage = msg.role === "assistant"
      ? { input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, cacheWrite: msg.usage.cacheWrite, cost: msg.usage.cost.total }
      : undefined;
    const reading = meter.measure({
      entries: event.context.contextEntries.filter((e) => e.messages.length > 0).map((e) => ({ id: e.sourceEntry.id, messages: e.messages })),
      usage, contextWindow: ctx.model?.contextWindow ?? 0, turn, startedAt, now: Date.now(), jobsRunning: jobs.running(),
    });
    if (event.toolResults.length === 0) return undefined; // usage still counted above
    // D18: one custom_message at the end, once per turn with tool results.
    return { entries: [{ type: "custom_message", customType: "freehand-meter", content: meter.render(reading), display: true }] };
  });

  pi.on("session_shutdown", () => {
    killJobs(); // D21, idempotent
    return undefined;
  });
}
