import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { registerAmpAgentsGuidance } from "../src/amp-agents-runtime.js";

export default function ampAgentsExtension(pi: ExtensionAPI): void {
	registerAmpAgentsGuidance(pi);
}
