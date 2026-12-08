// Throwaway M0 spike: harness smoke test. Captures payloads only.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { capture } from "./capture.ts";

export default function (pi: ExtensionAPI) {
	capture(pi, "hello");
}
