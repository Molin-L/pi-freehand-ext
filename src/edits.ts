// context_edit (FR-7..FR-9, D13, D14, D20): validate an omit/replace/restore request
// against the projected entries and plan pi context_edit drafts that keep tool-call
// pairs valid. Drafts are queued here and returned from turn_end by index.ts.
import { defineTool, type ContextEditEntryDraft, type ProjectedSessionEntry, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export type EditOp = "omit" | "replace" | "restore";
export interface EditRequest { id: string; op: EditOp; text?: string }
export type EditPlan = { drafts: ContextEditEntryDraft[]; tokensRemoved: number } | { error: string };

export const EDIT_PARAMS = Type.Object({
  id: Type.String({ description: "Session entry id to edit, as shown by the meter." }),
  op: Type.Union([Type.Literal("omit"), Type.Literal("replace"), Type.Literal("restore")], { description: "omit, replace or restore." }),
  text: Type.Optional(Type.String({ description: "Replacement text; required for replace." })),
});

export const EDIT_DESCRIPTION =
  "Edit the context of the next requests: omit or replace an earlier entry by id, or restore its original content. " +
  "Omitting a tool call also omits its results. The raw history stays on disk.";

type Raw = { id: string; type: string; content?: unknown; message?: { role: string; content: unknown; toolCallId?: string; toolName?: string } };
type Content = NonNullable<ContextEditEntryDraft["replacement"]>["content"];

const tokens = (x: unknown): number => Math.ceil(JSON.stringify(x).length / 4);
const raw = (e: ProjectedSessionEntry): Raw => e.sourceEntry as unknown as Raw;
const role = (e: ProjectedSessionEntry): string | undefined => raw(e).message?.role;
const rawContent = (e: ProjectedSessionEntry): unknown => raw(e).message?.content ?? raw(e).content;
const size = (e: ProjectedSessionEntry): number => (e.messages.length === 0 ? 0 : tokens(e.messages));
// Projected messages once `replacement` applies; an omitted entry is rebuilt from its raw message.
function project(e: ProjectedSessionEntry, replacement: ContextEditEntryDraft["replacement"]): ProjectedSessionEntry["messages"] {
  const base = e.messages[0] ?? raw(e).message ?? { role: "custom", content: raw(e).content };
  return (replacement === null ? [] : [{ ...base, content: replacement.content }]) as ProjectedSessionEntry["messages"];
}

function callIds(e: ProjectedSessionEntry): string[] {
  const content = role(e) === "assistant" ? raw(e).message?.content : undefined;
  if (!Array.isArray(content)) return [];
  return (content as { type: string; id: string }[]).filter((b) => b.type === "toolCall").map((b) => b.id);
}

function isProtected(entries: ProjectedSessionEntry[], target: ProjectedSessionEntry): boolean {
  if (role(target) === "system") return true;
  if (target.messages.some((m) => (m as { role?: string }).role === "system")) return true;
  return entries.find((e) => raw(e).type === "message" && role(e) === "user") === target;
}

export function planEdit(entries: ProjectedSessionEntry[], req: EditRequest, opts: { replaceAssistantWithToolCalls: boolean }): EditPlan {
  const target = entries.find((e) => e.sourceEntry.id === req.id);
  if (!target) return { error: `unknown entry id ${req.id}` };
  if (isProtected(entries, target)) return { error: `entry ${req.id} is the system prompt or the task and cannot be edited` };
  const r = raw(target);
  const editable = (r.type === "message" && ["user", "assistant", "toolResult"].includes(role(target)!)) || r.type === "custom_message";
  if (!editable) return { error: `entry ${req.id} (${r.type}) is not a message and cannot be edited` };
  const results = (ids: string[]) => entries.filter((e) => role(e) === "toolResult" && ids.includes(raw(e).message!.toolCallId!));
  const owner = role(target) === "toolResult" ? entries.find((e) => callIds(e).includes(r.message!.toolCallId!)) : undefined;
  // An assistant entry with tool calls moves with its results (FR-8), and so does a
  // result whose call is currently omitted, so a restore never leaves one half alone.
  let group = [target];
  if (callIds(target).length > 0) group = [target, ...results(callIds(target))];
  else if (req.op !== "replace" && owner && owner.messages.length === 0) group = [owner, ...results(callIds(owner))];
  const edit = (e: ProjectedSessionEntry, replacement: ContextEditEntryDraft["replacement"]) => ({
    draft: { type: "context_edit" as const, targetId: e.sourceEntry.id, replacement },
    removed: size(e) - (replacement === null ? 0 : tokens(project(e, replacement))),
  });
  let planned: { draft: ContextEditEntryDraft; removed: number }[];
  if (req.op === "restore") {
    planned = group.map((e) => edit(e, { content: rawContent(e) as Content }));
  } else if (req.op === "omit") {
    planned = group.map((e) => {
      if (group.length > 1 || role(e) !== "toolResult") return edit(e, null);
      const stub = `[omitted ${e.sourceEntry.id}: ${raw(e).message!.toolName ?? "tool"} result, ${size(e)} tokens; context_edit restore ${e.sourceEntry.id} brings it back]`;
      return edit(e, { content: [{ type: "text", text: stub }] });
    });
  } else {
    if (req.text === undefined) return { error: "replace needs text" };
    if (owner && owner.messages.length === 0) return { error: `the tool call of ${req.id} is omitted; restore ${owner.sourceEntry.id} first` };
    if (callIds(target).length > 0 && !opts.replaceAssistantWithToolCalls) {
      return { error: `entry ${req.id} holds tool calls; replace would orphan its results, use omit instead` };
    }
    const content = role(target) === "user" || r.type === "custom_message" ? req.text : [{ type: "text", text: req.text }];
    planned = [edit(target, { content: content as Content })];
  }
  return { drafts: planned.map((p) => p.draft), tokensRemoved: planned.reduce((n, p) => n + p.removed, 0) };
}

export interface EditQueue { drafts: ContextEditEntryDraft[]; tokensRemoved: number; count: number }

export function createEditTool(opts: { getEntries: () => ProjectedSessionEntry[]; replaceAssistantWithToolCalls: boolean }): {
  tool: ToolDefinition;
  drain(): EditQueue;
} {
  let queue: EditQueue = { drafts: [], tokensRemoved: 0, count: 0 };
  const tool = defineTool({
    name: "context_edit", label: "context_edit",
    description: EDIT_DESCRIPTION, parameters: EDIT_PARAMS,
    async execute(_id, params) {
      // Edits queued earlier in this turn count as applied, so a batch keeps pairs valid (FR-8).
      const entries = opts.getEntries().map((e) => {
        const d = queue.drafts.findLast((x) => x.targetId === e.sourceEntry.id);
        return d ? { ...e, messages: project(e, d.replacement) } : e;
      });
      const plan = planEdit(entries, params, { replaceAssistantWithToolCalls: opts.replaceAssistantWithToolCalls });
      if ("error" in plan) throw new Error(plan.error);
      queue.drafts.push(...plan.drafts);
      queue.tokensRemoved += plan.tokensRemoved;
      queue.count += 1;
      const n = plan.drafts.length;
      return {
        content: [{ type: "text", text: `queued: ${n} edit(s), applies from the next request` }],
        details: { drafts: n, tokensRemoved: plan.tokensRemoved },
      };
    },
  });
  function drain(): EditQueue {
    const out = queue;
    queue = { drafts: [], tokensRemoved: 0, count: 0 };
    return out;
  }
  return { tool, drain };
}
