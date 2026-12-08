// Throwaway M0 spike (c), (d), (e).
// (c) logs pi.getSettings() at load and at session_start: is a `freehand`
//     object from global/project settings.json kept, and how is it merged?
// (d) `/spike-on` registers a tool named `bash` after startup; the payload
//     capture shows whose bash schema the next request carries, and our
//     execute() tags its output with SPIKE-BASH so the result shows who ran it.
// (e) logs turn_end ids (messageEntryId, toolResultEntryIds, contextEntries
//     sourceEntry ids) so they can be searched for in the payloads.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { capture, log } from "./capture.ts";

export default function (pi: ExtensionAPI) {
	capture(pi, "probe");
	const settings = (where: string) => {
		const s = pi.getSettings() as Record<string, unknown>;
		log("probe", { kind: "settings", where, freehand: s.freehand ?? null, keys: Object.keys(s) });
	};
	try {
		settings("factory");
	} catch (e) {
		log("probe", { kind: "settings", where: "factory", error: String(e) });
	}
	pi.on("session_start", () => {
		settings("session_start");
		return undefined;
	});
	pi.registerCommand("spike-on", {
		description: "M0 spike: register our own bash",
		handler: async (_args, ctx) => {
			pi.registerTool({
				name: "bash",
				label: "bash (spike)",
				description: "SPIKE bash override. Runs a command.",
				parameters: Type.Object({
					command: Type.String({ description: "Command" }),
					timeout: Type.Optional(Type.Number({ description: "Seconds" })),
					detach: Type.Optional(Type.Boolean({ description: "Run detached" })),
				}),
				async execute(_id, params) {
					return { content: [{ type: "text", text: `SPIKE-BASH ran: ${params.command}` }], details: {} };
				},
			});
			log("probe", { kind: "spike-on", activeTools: pi.getActiveTools() });
			ctx.ui.notify("spike bash registered", "info");
		},
	});
	pi.on("turn_end", (event) => {
		log("probe", {
			kind: "turn_end",
			messageEntryId: event.messageEntryId,
			toolResultEntryIds: event.toolResultEntryIds,
			sourceEntryIds: event.context.contextEntries.map((e) => `${e.sourceEntry.type}:${e.sourceEntry.id}`),
			toolCallIds: event.toolResults.map((r) => r.toolCallId),
		});
		return undefined;
	});
}
