// Throwaway M0 spike (b): context_edit entries from turn_end.
// SPIKE_STEP picks the edit written at the first turn_end of this pi process;
// the target is always the FIRST assistant entry that holds tool calls (A1)
// and its tool-result entries (R1). Restore reads the raw content from
// ProjectedSessionEntry.sourceEntry (D14).
//   replace-assistant  string replacement on A1
//   restore-assistant  {content: A1 raw content}
//   omit-result        null on R1
//   stub-result        one-line string replacement on R1 (D20 stub form)
//   restore-result     {content: R1 raw content}
//   omit-pair          null on A1 and R1 in one batch (D20)
//   restore-pair       {content: raw} on A1 and R1 in one batch
import type { ContextEditEntryDraft, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { capture, log } from "./capture.ts";

type Raw = { id: string; type: string; message?: { role: string; content: unknown; toolCallId?: string } };

export default function (pi: ExtensionAPI) {
	capture(pi, "omit-restore");
	const step = process.env.SPIKE_STEP ?? "none";
	let done = false;
	pi.on("turn_end", (event) => {
		const raws = event.context.contextEntries.map((e) => e.sourceEntry as Raw);
		log("omit-restore", {
			kind: "turn_end",
			step,
			outcome: event.outcome,
			turnIndex: event.turnIndex,
			messageEntryId: event.messageEntryId,
			toolResultEntryIds: event.toolResultEntryIds,
			contextEntries: event.context.contextEntries.map((e) => ({
				id: e.sourceEntry.id,
				type: e.sourceEntry.type,
				role: (e.sourceEntry as Raw).message?.role,
				projectedMessages: e.messages.length,
			})),
		});
		if (done || step === "none") return undefined;
		done = true;
		const a1 = raws.find(
			(r) => r.message?.role === "assistant" && Array.isArray(r.message.content) && (r.message.content as { type: string }[]).some((b) => b.type === "toolCall"),
		);
		if (!a1) return undefined;
		const callIds = (a1.message!.content as { type: string; id: string }[]).filter((b) => b.type === "toolCall").map((b) => b.id);
		const r1 = raws.filter((r) => r.message?.role === "toolResult" && callIds.includes(r.message.toolCallId!));
		const restore = (r: Raw): ContextEditEntryDraft => ({ type: "context_edit", targetId: r.id, replacement: { content: r.message!.content as never } });
		const edits: Record<string, ContextEditEntryDraft[]> = {
			"replace-assistant": [{ type: "context_edit", targetId: a1.id, replacement: { content: "[spike: assistant entry replaced]" } }],
			"restore-assistant": [restore(a1)],
			"omit-result": r1.map((r) => ({ type: "context_edit", targetId: r.id, replacement: null })),
			"stub-result": r1.map((r) => ({ type: "context_edit", targetId: r.id, replacement: { content: `[omitted ${r.id}: bash result, 2 tokens; context_edit restore ${r.id} brings it back]` } })),
			"restore-result": r1.map(restore),
			"omit-pair": [a1, ...r1].map((r) => ({ type: "context_edit", targetId: r.id, replacement: null })),
			"restore-pair": [a1, ...r1].map(restore),
		};
		const entries = edits[step];
		log("omit-restore", { kind: "edit", step, a1: a1.id, r1: r1.map((r) => r.id), entries });
		return { entries };
	});
}
