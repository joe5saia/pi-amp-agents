import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { loadAmpAgentsConfig } from "../src/amp-config.js";
import { createAmpGuidanceState } from "../src/amp-state.js";

export default function ampAgentsExtension(pi: ExtensionAPI): void {
	const state = createAmpGuidanceState();

	pi.on("session_start", async (_event, ctx) => {
		const config = await loadAmpAgentsConfig(ctx.cwd);
		await state.initialize(ctx.cwd, config);
	});

	pi.on("before_agent_start", async (event) => {
		state.rememberPiLoadedContext(event.systemPromptOptions.contextFiles ?? []);
		await state.activateFromPrompt(event.prompt);

		const promptAppend = state.renderStaticSystemPromptAppend();
		if (!promptAppend) {
			return undefined;
		}

		return {
			systemPrompt: `${event.systemPrompt}\n\n${promptAppend}`,
		};
	});

	pi.on("tool_call", async (event, ctx) => {
		return state.observeToolCall(event, ctx.cwd);
	});

	pi.on("tool_result", async (event, ctx) => {
		await state.observeToolResult(event, ctx.cwd);
		return undefined;
	});

	pi.on("context", async (event) => {
		const guidance = state.renderDynamicContextMessage();
		if (!guidance) {
			return undefined;
		}

		return {
			messages: [
				...event.messages,
				{
					role: "custom",
					customType: "amp-agents-guidance",
					content: guidance,
					display: false,
					timestamp: Date.now(),
				},
			],
		};
	});

	pi.registerCommand("agents-md", {
		description: "List, reload, or debug Amp-compatible AGENTS.md guidance",
		handler: async (args, ctx) => {
			const command = args.trim() || "list";
			if (command === "reload") {
				await state.reload();
				ctx.ui.notify("Reloaded Amp-compatible AGENTS.md guidance.", "info");
				return;
			}
			if (command === "debug") {
				ctx.ui.notify(state.renderDebug(), "info");
				return;
			}
			if (command === "list") {
				ctx.ui.notify(state.renderList(), "info");
				return;
			}
			ctx.ui.notify("Usage: /agents-md list | reload | debug", "warning");
		},
	});
}
