import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULTS, loadConfig, renderPrompt, resolveMode } from "../../src/config.ts";

function dirs(global?: string, project?: string) {
  const root = mkdtempSync(join(tmpdir(), "freehand-config-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "proj");
  mkdirSync(agentDir);
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  if (global !== undefined) writeFileSync(join(agentDir, "settings.json"), global);
  if (project !== undefined) writeFileSync(join(cwd, ".pi", "settings.json"), project);
  return { agentDir, cwd };
}

test("DEFAULTS holds every PRD configuration key with its default", () => {
  assert.deepEqual(DEFAULTS, {
    mode: "off",
    prompt_file: null,
    timeout_default_s: 120,
    timeout_ceiling_s: 3600,
    output_cap_bytes: 32768,
    meter_top_n: 5,
    overflow_policy: "compact",
    log_path: null,
  });
});

test("no settings files gives the defaults", () => {
  assert.deepEqual(loadConfig(dirs()), { ...DEFAULTS, mode_layers: { project: undefined, global: undefined } });
});

test("project overrides global key by key; unknown keys are ignored", () => {
  const d = dirs(
    JSON.stringify({ freehand: { mode: "off", meter_top_n: 7, log_path: "/g", extra: 1 }, quietStartup: true }),
    JSON.stringify({ freehand: { mode: "on", overflow_policy: "fail" } }),
  );
  assert.deepEqual(loadConfig(d), {
    ...DEFAULTS,
    mode: "on",
    meter_top_n: 7,
    log_path: "/g",
    overflow_policy: "fail",
    mode_layers: { project: "on", global: "off" },
  });
});

test("pi settings supply the values; an untrusted project does not count as the mode source", () => {
  const d = dirs(JSON.stringify({ freehand: { mode: "off" } }), JSON.stringify({ freehand: { mode: "on" } }));
  const untrusted = loadConfig({ ...d, piSettings: { freehand: { mode: "off", meter_top_n: 3 } } });
  assert.equal(untrusted.mode, "off");
  assert.equal(untrusted.meter_top_n, 3);
  assert.deepEqual(untrusted.mode_layers, { project: undefined, global: "off" });
  const trusted = loadConfig({ ...d, piSettings: { freehand: { mode: "on" } } });
  assert.deepEqual(trusted.mode_layers, { project: "on", global: "off" });
});

test("invalid JSON gives an error naming the file", () => {
  const d = dirs(undefined, "{ not json");
  assert.throws(() => loadConfig(d), (e: Error) => e.message.includes(join(d.cwd, ".pi", "settings.json")) && /invalid JSON/.test(e.message));
});

test("an invalid value gives an error naming the key", () => {
  assert.throws(() => loadConfig(dirs(JSON.stringify({ freehand: { mode: "maybe" } }))), /invalid value for mode/);
  assert.throws(() => loadConfig(dirs(JSON.stringify({ freehand: { output_cap_bytes: "big" } }))), /invalid value for output_cap_bytes/);
});

test("mode precedence: command > flag > project > global > default, with the winning source", () => {
  const all = { command: "off", flag: "on", project: "off", global: "on" } as const;
  assert.deepEqual(resolveMode(all), { mode: "off", source: "command" });
  assert.deepEqual(resolveMode({ ...all, command: undefined }), { mode: "on", source: "flag" });
  assert.deepEqual(resolveMode({ ...all, command: undefined, flag: undefined }), { mode: "off", source: "project" });
  assert.deepEqual(resolveMode({ global: "on", flag: "" }), { mode: "on", source: "global" });
  assert.deepEqual(resolveMode({}), { mode: "off", source: "default" });
});

test("an invalid --freehand value is an error", () => {
  assert.throws(() => resolveMode({ flag: "yes" }), /--freehand must be on or off/);
});

test("renderPrompt fills the placeholders from prompt_file, resolved against cwd", () => {
  const d = dirs();
  writeFileSync(join(d.cwd, "p.md"), "cwd={{cwd}} d={{timeout_default_s}} t={{timeout_ceiling_s}} o={{output_cap_bytes}} n={{meter_top_n}} {{other}}");
  const out = renderPrompt({ ...DEFAULTS, prompt_file: "p.md" }, { cwd: d.cwd });
  assert.equal(out, `cwd=${d.cwd} d=120 t=3600 o=32768 n=5 {{other}}`);
});

test("renderPrompt reads the bundled prompt and fills every placeholder", () => {
  const out = renderPrompt(DEFAULTS, { cwd: "/work/dir" });
  assert.match(out, /\/work\/dir/);
  assert.match(out, /default 120, ceiling 3600/);
  assert.doesNotMatch(out, /\{\{/);
});
