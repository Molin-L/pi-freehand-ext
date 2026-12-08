// Isolation (PRD NFR Isolation, D17): with the mode off, the provider payloads
// are byte-identical with and without the extension loaded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runPi, type RunPiResult } from "./harness.ts";
import type { Turn } from "./fake-server.ts";

const script: Turn[] = [
  { text: "Running it.", toolCalls: [{ name: "bash", input: { command: "echo hello" } }] },
  { text: "Done." },
];

// Each run has its own temp working dir, and pi puts it in the system prompt.
// That path is the only field that differs between two runs without the
// extension (see README.md), so it is replaced by a placeholder.
function normalized(run: RunPiResult): string[] {
  const cwd = JSON.stringify(run.cwd).slice(1, -1);
  return run.payloads.map((p) => JSON.stringify(p).split(cwd).join("<cwd>"));
}

for (const api of ["anthropic-messages", "openai-completions"] as const) {
  test(`mode off: payloads are byte-identical with and without the extension (${api})`, async () => {
    const without = await runPi({ script, api });
    const withExt = await runPi({ script, api, extensions: ["src/index.ts"] });

    assert.equal(without.payloads.length, 2, "one request per scripted turn");
    assert.match(without.stdout, /Done\./);
    assert.match(JSON.stringify(without.payloads[1]), /hello\\n/, "bash tool result reaches the second request");
    assert.deepEqual(normalized(withExt), normalized(without));
  });
}
