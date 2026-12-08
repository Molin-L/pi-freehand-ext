import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProjectedSessionEntry } from "@earendil-works/pi-coding-agent";
import { createEditTool, planEdit, type EditRequest } from "../../src/edits.ts";

// Synthetic projection: task, assistant with two bash calls, their results, a later user turn,
// a plain assistant reply, a meter custom message and a state-only entry.
function msg(id: string, message: Record<string, unknown>): ProjectedSessionEntry {
  return { sourceEntry: { type: "message", id, parentId: null, timestamp: "", message }, messages: [message] } as unknown as ProjectedSessionEntry;
}
const calls = [
  { type: "text", text: "running two commands" },
  { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
  { type: "toolCall", id: "c2", name: "bash", arguments: { command: "cat README.md" } },
];
const out1 = [{ type: "text", text: "a\nb\nc\n".repeat(50) }];
const out2 = [{ type: "text", text: "# readme\n" }];
function entries(): ProjectedSessionEntry[] {
  return [
    msg("u1", { role: "user", content: "fix the bug", timestamp: 0 }),
    msg("a1", { role: "assistant", content: calls }),
    msg("r1", { role: "toolResult", toolCallId: "c1", toolName: "bash", content: out1, isError: false }),
    msg("r2", { role: "toolResult", toolCallId: "c2", toolName: "bash", content: out2, isError: false }),
    msg("u2", { role: "user", content: "also run tests", timestamp: 1 }),
    msg("a2", { role: "assistant", content: [{ type: "text", text: "done" }] }),
    { sourceEntry: { type: "custom_message", id: "m1", parentId: null, timestamp: "", customType: "freehand-meter", content: "[harness] turn 1", display: true }, messages: [{ role: "custom", content: "[harness] turn 1" }] },
    { sourceEntry: { type: "model_change", id: "mc", parentId: null, timestamp: "" }, messages: [] },
  ] as unknown as ProjectedSessionEntry[];
}
const strict = { replaceAssistantWithToolCalls: false };
function plan(req: EditRequest, es = entries(), opts = strict) {
  const p = planEdit(es, req, opts);
  if ("error" in p) assert.fail(p.error);
  return p;
}
const tok = (x: unknown) => Math.ceil(JSON.stringify(x).length / 4);
/** Projection as pi would show it after the drafts apply. */
function apply(es: ProjectedSessionEntry[], drafts: ReturnType<typeof plan>["drafts"]): ProjectedSessionEntry[] {
  return es.map((e) => {
    const d = drafts.find((x) => x.targetId === e.sourceEntry.id);
    if (!d) return e;
    const m = e.messages[0] as Record<string, unknown>;
    return { ...e, messages: d.replacement === null ? [] : [{ ...m, content: d.replacement.content }] } as ProjectedSessionEntry;
  });
}

test("omit on a tool result writes one D20 stub replacement", () => {
  const p = plan({ id: "r1", op: "omit" });
  const n = tok([entries()[2]!.messages[0]]);
  const stub = `[omitted r1: bash result, ${n} tokens; context_edit restore r1 brings it back]`;
  assert.deepEqual(p.drafts, [{ type: "context_edit", targetId: "r1", replacement: { content: [{ type: "text", text: stub }] } }]);
  assert.equal(p.tokensRemoved, n - tok([{ ...entries()[2]!.messages[0], content: [{ type: "text", text: stub }] }]));
  assert.ok(p.tokensRemoved > 0);
});

test("omit on an assistant with two tool calls writes three null edits in one batch", () => {
  const p = plan({ id: "a1", op: "omit" });
  assert.deepEqual(p.drafts.map((d) => [d.targetId, d.replacement]), [["a1", null], ["r1", null], ["r2", null]]);
  const es = entries();
  assert.equal(p.tokensRemoved, tok(es[1]!.messages) + tok(es[2]!.messages) + tok(es[3]!.messages));
});

test("restore brings back the raw content of each target", () => {
  const es = entries();
  const omittedPair = apply(es, plan({ id: "a1", op: "omit" }).drafts);
  const pair = plan({ id: "a1", op: "restore" }, omittedPair);
  assert.deepEqual(pair.drafts, [
    { type: "context_edit", targetId: "a1", replacement: { content: calls } },
    { type: "context_edit", targetId: "r1", replacement: { content: out1 } },
    { type: "context_edit", targetId: "r2", replacement: { content: out2 } },
  ]);
  assert.equal(pair.tokensRemoved, -plan({ id: "a1", op: "omit" }).tokensRemoved); // omit + restore nets to 0
  assert.equal(plan({ id: "r1", op: "restore" }).tokensRemoved, 0); // no-op restore
  assert.equal(plan({ id: "u2", op: "replace", text: "also run tests" }).tokensRemoved, 0); // same-text replace
  // A result whose call is omitted restores with its call, so no result is left alone.
  assert.deepEqual(plan({ id: "r2", op: "restore" }, omittedPair).drafts.map((d) => d.targetId), ["a1", "r1", "r2"]);
  const stubbed = apply(es, plan({ id: "r1", op: "omit" }).drafts);
  assert.deepEqual(plan({ id: "r1", op: "restore" }, stubbed).drafts, [{ type: "context_edit", targetId: "r1", replacement: { content: out1 } }]);
  assert.deepEqual(plan({ id: "u2", op: "restore" }).drafts, [{ type: "context_edit", targetId: "u2", replacement: { content: "also run tests" } }]);
  assert.deepEqual(plan({ id: "m1", op: "restore" }).drafts, [{ type: "context_edit", targetId: "m1", replacement: { content: "[harness] turn 1" } }]);
});

test("replace on a user or a tool-result entry writes one replacement", () => {
  assert.deepEqual(plan({ id: "u2", op: "replace", text: "run tests" }).drafts, [{ type: "context_edit", targetId: "u2", replacement: { content: "run tests" } }]);
  assert.deepEqual(plan({ id: "r1", op: "replace", text: "3 files" }).drafts, [
    { type: "context_edit", targetId: "r1", replacement: { content: [{ type: "text", text: "3 files" }] } },
  ]);
  assert.deepEqual(plan({ id: "a2", op: "replace", text: "ok" }).drafts, [{ type: "context_edit", targetId: "a2", replacement: { content: [{ type: "text", text: "ok" }] } }]);
  assert.ok("error" in planEdit(entries(), { id: "r1", op: "replace" }, strict));
});

test("replace on an assistant with tool calls is refused, as the M0 spike requires", () => {
  const p = planEdit(entries(), { id: "a1", op: "replace", text: "summary" }, strict);
  assert.ok("error" in p && /tool calls/.test(p.error));
  const tool = createEditTool({ getEntries: entries, ...strict });
  return assert.rejects(tool.tool.execute("t", { id: "a1", op: "replace", text: "x" }, undefined, undefined, {} as never), /tool calls/)
    .then(() => assert.deepEqual(tool.drain().drafts, []));
});

test("edits on the system message, the task, an unknown id or a state entry error and queue nothing", async () => {
  const sys = { sourceEntry: { type: "message", id: "s0", parentId: null, timestamp: "", message: { role: "system", content: "x" } }, messages: [{ role: "system", content: "x" }] };
  const es = [sys as unknown as ProjectedSessionEntry, ...entries()];
  const tool = createEditTool({ getEntries: () => es, ...strict });
  for (const id of ["s0", "u1", "nope", "mc"]) {
    for (const op of ["omit", "replace", "restore"] as const) {
      assert.ok("error" in planEdit(es, { id, op, text: "t" }, strict), `${op} ${id}`);
      await assert.rejects(tool.tool.execute("t", { id, op, text: "t" }, undefined, undefined, {} as never));
    }
  }
  assert.deepEqual(tool.drain(), { drafts: [], tokensRemoved: 0, count: 0 });
});

test("drain returns the queued drafts once, with the tokens they remove", async () => {
  const tool = createEditTool({ getEntries: entries, ...strict });
  assert.equal(tool.tool.name, "context_edit");
  const r = await tool.tool.execute("t", { id: "a1", op: "omit" }, undefined, undefined, {} as never);
  assert.deepEqual(r.content, [{ type: "text", text: "queued: 3 edit(s), applies from the next request" }]);
  await tool.tool.execute("t", { id: "u2", op: "omit" }, undefined, undefined, {} as never);
  const d = tool.drain();
  assert.deepEqual(d.drafts.map((x) => x.targetId), ["a1", "r1", "r2", "u2"]);
  assert.equal(d.count, 2);
  assert.equal(d.tokensRemoved, plan({ id: "a1", op: "omit" }).tokensRemoved + plan({ id: "u2", op: "omit" }).tokensRemoved);
  assert.deepEqual(tool.drain(), { drafts: [], tokensRemoved: 0, count: 0 });
});

test("replace on a result whose tool call is omitted errors and queues nothing", async () => {
  const omitted = apply(entries(), plan({ id: "a1", op: "omit" }).drafts);
  const p = planEdit(omitted, { id: "r1", op: "replace", text: "x" }, strict);
  assert.ok("error" in p && /restore a1 first/.test(p.error));
  const tool = createEditTool({ getEntries: () => omitted, ...strict });
  await assert.rejects(tool.tool.execute("t", { id: "r1", op: "replace", text: "x" }, undefined, undefined, {} as never), /restore a1 first/);
  assert.deepEqual(tool.drain(), { drafts: [], tokensRemoved: 0, count: 0 });
});

test("edits queued earlier in the turn count as applied for the next call", async () => {
  const run = (tool: ReturnType<typeof createEditTool>, req: EditRequest) => tool.tool.execute("t", req, undefined, undefined, {} as never);
  // omit a1, then omit r1: r1 is already omitted with its call, so it stays null.
  let tool = createEditTool({ getEntries: entries, ...strict });
  await run(tool, { id: "a1", op: "omit" });
  await run(tool, { id: "r1", op: "omit" });
  let d = tool.drain();
  assert.deepEqual(apply(entries(), latest(d.drafts)).map((e) => e.messages.length), [1, 0, 0, 0, 1, 1, 1, 0]);
  // omit a1, then replace r1: refused, nothing more is queued.
  tool = createEditTool({ getEntries: entries, ...strict });
  await run(tool, { id: "a1", op: "omit" });
  await assert.rejects(run(tool, { id: "r1", op: "replace", text: "x" }), /restore a1 first/);
  assert.deepEqual(tool.drain().drafts.map((x) => x.replacement), [null, null, null]);
  // omit a1, then restore r1: the whole group comes back.
  tool = createEditTool({ getEntries: entries, ...strict });
  await run(tool, { id: "a1", op: "omit" });
  await run(tool, { id: "r1", op: "restore" });
  d = tool.drain();
  assert.deepEqual(apply(entries(), latest(d.drafts)), entries());
  assert.equal(d.tokensRemoved, 0);
});

/** pi keeps the latest edit per target. */
function latest(drafts: ReturnType<typeof plan>["drafts"]) {
  return [...new Map(drafts.map((x) => [x.targetId, x])).values()];
}
