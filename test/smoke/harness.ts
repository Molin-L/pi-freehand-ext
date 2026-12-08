// Smoke harness (D32): runs pi 1.0.0 in print mode against the scripted fake
// server, with temp agent, session and working dirs, and returns the captured
// provider payloads.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFakeServer, type FakeApi, type Turn } from "./fake-server.ts";

const repoRoot = join(import.meta.dirname, "..", "..");
const piCli = join(repoRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
const fakeProvider = join(import.meta.dirname, "fake-provider.ts");

export type RunPiOptions = {
  script: Turn[];
  /** Extension paths passed as `-e` (relative to the repo root), besides the fake provider. */
  extensions?: string[];
  /** Extra CLI args, placed before the prompt. Default prompt: "go". */
  args?: string[];
  env?: Record<string, string>;
  /** `freehand` objects written to global (<agentDir>/settings.json) and project (<cwd>/.pi/settings.json) pi settings (D5). */
  settings?: { global?: unknown; project?: unknown };
  api?: FakeApi;
  prompt?: string;
};

export type RunPiResult = {
  payloads: unknown[];
  stdout: string;
  stderr: string;
  sessionDir: string;
  cwd: string;
  agentDir: string;
};

export async function runPi(opts: RunPiOptions): Promise<RunPiResult> {
  const api = opts.api ?? "anthropic-messages";
  // Real path: pi reports the resolved cwd (on macOS /var is a link to /private/var).
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "freehand-smoke-")));
  const agentDir = join(tmp, "agent");
  const sessionDir = join(tmp, "sessions");
  const cwd = join(tmp, "work");
  for (const dir of [agentDir, sessionDir, cwd]) mkdirSync(dir, { recursive: true });
  const capture = join(tmp, "capture.jsonl");

  if (opts.settings?.global !== undefined) writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ freehand: opts.settings.global }));
  if (opts.settings?.project !== undefined) {
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ freehand: opts.settings.project }));
  }

  const server = await startFakeServer(opts.script, api);
  try {
    const args = [
      piCli,
      "--print",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      "-e", fakeProvider,
      ...(opts.extensions ?? []).flatMap((e) => ["-e", resolve(repoRoot, e)]),
      "--provider", "fake",
      "--model", "fake-model",
      ...(opts.args ?? []),
      opts.prompt ?? "go",
    ];
    const env: Record<string, string | undefined> = {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      PI_TELEMETRY: "0",
      FREEHAND_FAKE_URL: server.url,
      FREEHAND_FAKE_API: api,
      FREEHAND_CAPTURE: capture,
      ...opts.env,
    };
    const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.stderr.on("data", (d: Buffer) => (err += d.toString()));
      child.on("error", reject);
      child.on("close", (c) => resolve({ code: c, stdout: out, stderr: err }));
    });
    if (code !== 0) throw new Error(`pi exited with ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
    const payloads = existsSync(capture)
      ? readFileSync(capture, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as unknown)
      : [];
    return { payloads, stdout, stderr, sessionDir, cwd, agentDir };
  } finally {
    await server.close();
  }
}
