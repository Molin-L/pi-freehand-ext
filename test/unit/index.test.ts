import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import freehand from "../../src/index.ts";

test("load registers only the flag, the command and the handlers, and no tool (D17)", () => {
  const calls: string[] = [];
  const pi = new Proxy({}, {
    get: (_target, prop) => (...args: unknown[]) => {
      calls.push(prop === "on" || prop === "registerFlag" || prop === "registerCommand" ? `${String(prop)}:${String(args[0])}` : String(prop));
    },
  }) as ExtensionAPI;
  assert.equal(freehand(pi), undefined);
  assert.deepEqual(calls.sort(), [
    "on:before_agent_start", "on:session_before_compact", "on:session_shutdown", "on:session_start", "on:turn_end",
    "registerCommand:freehand", "registerFlag:freehand",
  ]);
});
