import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

type Mode = "on" | "off";
export type Config = {
  mode: Mode; prompt_file: string | null; timeout_default_s: number; timeout_ceiling_s: number; output_cap_bytes: number;
  meter_top_n: number; overflow_policy: "compact" | "fail"; log_path: string | null;
};
export type ModeSource = "command" | "flag" | "project" | "global" | "default";
export type LoadedConfig = Config & { mode_layers: { project?: Mode; global?: Mode } }; // mode per settings file

export const DEFAULTS: Config = {
  mode: "off", prompt_file: null, timeout_default_s: 120, timeout_ceiling_s: 3600, output_cap_bytes: 32768,
  meter_top_n: 5, overflow_policy: "compact", log_path: null,
};
const ENUMS: Partial<Record<keyof Config, unknown[]>> = { mode: ["on", "off"], overflow_policy: ["compact", "fail"] };

function freehandOf(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  let json: unknown;
  try { json = JSON.parse(readFileSync(file, "utf8")); } catch (e) { throw new Error(`freehand: invalid JSON in ${file}: ${(e as Error).message}`); }
  const fh = (json as { freehand?: unknown } | null)?.freehand;
  return fh && typeof fh === "object" ? (fh as Record<string, unknown>) : {};
}

// D5, spike (c): values from pi settings' `freehand` object when given, else from both settings.json files.
export function loadConfig(opts: { cwd: string; agentDir: string; piSettings?: unknown }): LoadedConfig {
  const global = freehandOf(resolve(opts.agentDir, "settings.json"));
  const project = freehandOf(resolve(opts.cwd, ".pi", "settings.json"));
  const fromPi = (opts.piSettings as { freehand?: Record<string, unknown> } | undefined)?.freehand;
  const merged = opts.piSettings === undefined ? { ...global, ...project } : { ...fromPi };
  const cfg: Config = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof Config)[]) {
    const v = merged[key]; if (v === undefined) continue;
    const ok = ENUMS[key] ? ENUMS[key].includes(v) : DEFAULTS[key] === null ? v === null || typeof v === "string" : typeof v === "number" && v > 0;
    if (!ok) throw new Error(`freehand: invalid value for ${key}: ${JSON.stringify(v)}`);
    (cfg as Record<string, unknown>)[key] = v;
  }
  const projectMode = project.mode === merged.mode ? (project.mode as Mode | undefined) : undefined;
  return { ...cfg, mode_layers: { project: projectMode, global: global.mode as Mode | undefined } };
}

export function resolveMode(opts: { command?: Mode; flag?: string; project?: Mode; global?: Mode }): { mode: Mode; source: ModeSource } {
  if (opts.flag !== undefined && opts.flag !== "" && opts.flag !== "on" && opts.flag !== "off") throw new Error(`freehand: --freehand must be on or off, got ${JSON.stringify(opts.flag)}`);
  for (const source of ["command", "flag", "project", "global"] as const) {
    const mode = source === "flag" ? (opts.flag || undefined) as Mode | undefined : opts[source];
    if (mode) return { mode, source };
  }
  return { mode: "off", source: "default" };
}

export function renderPrompt(cfg: Config, vars: { cwd: string }): string {
  const file = cfg.prompt_file ? resolve(vars.cwd, cfg.prompt_file) : new URL("./prompt.md", import.meta.url);
  const values: Record<string, string> = { cwd: vars.cwd, timeout_default_s: String(cfg.timeout_default_s), timeout_ceiling_s: String(cfg.timeout_ceiling_s), output_cap_bytes: String(cfg.output_cap_bytes), meter_top_n: String(cfg.meter_top_n) };
  return readFileSync(file, "utf8").replace(/\{\{(\w+)\}\}/g, (m, k: string) => values[k] ?? m);
}
