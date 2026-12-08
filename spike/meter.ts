// Throwaway M0 spike (a): the meter as one custom_message entry returned from
// turn_end, once per turn that had tool results (D18 primary form).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { capture, log } from "./capture.ts";

export default function (pi: ExtensionAPI) {
	capture(pi, "meter");
	let n = 0;
	pi.on("turn_end", (event) => {
		log("meter", {
			kind: "turn_end",
			turnIndex: event.turnIndex,
			messageEntryId: event.messageEntryId,
			toolResultEntryIds: event.toolResultEntryIds,
		});
		if (event.toolResults.length === 0) return undefined;
		n++;
		return {
			entries: [
				{
					type: "custom_message",
					customType: "freehand-meter",
					display: true,
					content: `[meter ${n}] ctx 1234/200000 tok, cached 90%, $0.01, 3s, turn ${event.turnIndex}, jobs 0`,
				},
			],
		};
	});
}
