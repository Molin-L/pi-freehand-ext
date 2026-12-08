// Replacement `bash` tool (D12): model-set timeout (FR-3), detached jobs (FR-4), output cap (FR-5, D34).
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const BASH_PARAMS = Type.Object({
  command: Type.String({ description: "Bash command." }),
  timeout: Type.Optional(Type.Number({ description: "Seconds." })),
  detach: Type.Optional(Type.Boolean({ description: "Run as a background job." })),
});

export const BASH_DESCRIPTION =
  "Run a bash command; returns combined stdout and stderr, then the exit status. " +
  "Set `timeout` for long commands and `detach` for jobs.";

export interface Jobs {
  start(command: string, cwd: string, logPath: string): { id: string; pid: number; log: string };
  running(): number;
  startedCount(): number;
  killAll(): void;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // group already gone
  }
}

export function createJobs(): Jobs {
  let live: number[] = [];
  let started = 0;
  return {
    start(command, cwd, logPath) {
      const fd = openSync(logPath, "a");
      try {
        const child = spawn("bash", ["-c", command], { cwd, detached: true, stdio: ["ignore", fd, fd] });
        child.on("error", () => {});
        child.unref();
        if (child.pid === undefined) throw new Error(`failed to start job: ${command}`);
        started += 1;
        live.push(child.pid);
        return { id: `j${started}`, pid: child.pid, log: logPath };
      } finally {
        closeSync(fd);
      }
    },
    running: () => (live = live.filter(groupAlive)).length,
    startedCount: () => started,
    killAll() {
      for (const pid of live) killGroup(pid);
      live = [];
    },
  };
}

interface RunResult { output: Buffer; exitCode: number | null; timedOut: boolean; aborted: boolean }

function runForeground(command: string, cwd: string, timeoutS: number, signal: AbortSignal | undefined): Promise<RunResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    const child = spawn("bash", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.stderr.on("data", (c: Buffer) => chunks.push(c));
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutS * 1000);
    const onAbort = () => {
      aborted = true;
      killGroup(child.pid);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    const finish = (exitCode: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ output: Buffer.concat(chunks), exitCode, timedOut, aborted });
    };
    child.on("error", (err) => {
      chunks.push(Buffer.from(`${err.message}\n`));
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

export function createBashTool(opts: { timeoutDefaultS: number; timeoutCeilingS: number; outputCapBytes: number; outDir: () => string; jobs: Jobs }): {
  tool: ToolDefinition;
  timeoutCount(): number;
} {
  let timeouts = 0;
  let outputs = 0;
  const tool = defineTool({
    name: "bash",
    label: "bash",
    description: BASH_DESCRIPTION,
    parameters: BASH_PARAMS,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const dir = opts.outDir();
      mkdirSync(dir, { recursive: true });
      if (params.detach) {
        const n = opts.jobs.startedCount() + 1;
        const job = opts.jobs.start(params.command, ctx.cwd, join(dir, `job-j${n}.log`));
        return {
          content: [{ type: "text", text: `job ${job.id} pid ${job.pid} log ${job.log}` }],
          details: { jobId: job.id, pid: job.pid, log: job.log },
        };
      }
      const asked = params.timeout !== undefined && params.timeout > 0 ? params.timeout : opts.timeoutDefaultS; // unset or not positive: default
      const limit = Math.min(asked, opts.timeoutCeilingS);
      const run = await runForeground(params.command, ctx.cwd, limit, signal);
      if (run.timedOut) timeouts += 1;
      let text = run.output.toString("utf8");
      let outputPath: string | undefined;
      if (run.output.length > opts.outputCapBytes) {
        outputs += 1;
        outputPath = join(dir, `out-${outputs}.log`);
        writeFileSync(outputPath, run.output);
        const half = Math.floor(opts.outputCapBytes / 2);
        const total = run.output.length;
        const head = run.output.subarray(0, half).toString("utf8");
        const tail = run.output.subarray(total - half).toString("utf8");
        text = `${head}\n[... ${total - 2 * half} bytes omitted; full output (${total} bytes): ${outputPath}]\n${tail}`;
      }
      const status = run.timedOut ? `timeout after ${limit}s` : run.aborted ? "aborted" : String(run.exitCode);
      const sep = text === "" || text.endsWith("\n") ? "" : "\n";
      return {
        content: [{ type: "text", text: `${text}${sep}exit: ${status}` }],
        details: { exitCode: run.exitCode, timedOut: run.timedOut, capped: outputPath !== undefined, outputPath },
      };
    },
  });
  return { tool, timeoutCount: () => timeouts };
}
