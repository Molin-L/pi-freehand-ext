import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import freehand from "../../src/index.ts";

test("the extension entry point is a no-op that touches no pi API", () => {
  const calls: string[] = [];
  const pi = new Proxy({}, {
    get: (_target, prop) => {
      calls.push(String(prop));
      return () => undefined;
    },
  }) as ExtensionAPI;
  assert.equal(freehand(pi), undefined);
  assert.deepEqual(calls, []);
});
