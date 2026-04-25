import type {
	BeforeAgentStartEvent,
	BeforeAgentStartEventResult,
	ContextEvent,
	ExtensionAPI,
	ToolCallEvent,
	ToolCallEventResult,
	ToolResultEvent,
} from "@mariozechner/pi-coding-agent";
import { type AmpAgentsConfig, loadAmpAgentsConfig } from "./amp-config.js";
import { createAmpGuidanceState } from "./amp-state.js";

export interface AmpAgentsExtensionOptions {
	readonly configOverrides?: Partial<AmpAgentsConfig>;
	readonly now?: () => number;
}

export interface AmpAgentsController {
	reload(): Promise<void>;
	renderList(): string;
	renderDebug(): string;
}

type AmpContextResult = {
	readonly messages: ContextEvent["messages"];
};

export function registerAmpAgentsGuidance(
	pi: ExtensionAPI,
	options: AmpAgentsExtensionOptions = {},
): AmpAgentsController {
	const runtime = new AmpAgentsRuntime(options);

	pi.on("session_start", async (_event, ctx) => {
		await runtime.start(ctx.cwd);
	});

	pi.on("before_agent_start", async (event) => {
		return runtime.beforeAgentStart(event);
	});

	pi.on("tool_call", async (event, ctx) => {
		return runtime.toolCall(event, ctx.cwd);
	});

	pi.on("tool_result", async (event, ctx) => {
		return runtime.toolResult(event, ctx.cwd);
	});

	pi.on("context", async (event) => {
		return runtime.context(event);
	});

	pi.registerCommand("agents-md", {
		description: "List, reload, or debug Amp-compatible AGENTS.md guidance",
		handler: async (args, ctx) => {
			const command = args.trim() || "list";
			if (command === "reload") {
				await runtime.reload();
				ctx.ui.notify("Reloaded Amp-compatible AGENTS.md guidance.", "info");
				return;
			}
			if (command === "debug") {
				ctx.ui.notify(runtime.renderDebug(), "info");
				return;
			}
			if (command === "list") {
				ctx.ui.notify(runtime.renderList(), "info");
				return;
			}
			ctx.ui.notify("Usage: /agents-md list | reload | debug", "warning");
		},
	});

	return runtime;
}

class AmpAgentsRuntime implements AmpAgentsController {
	private readonly state = createAmpGuidanceState();
	private readonly now: () => number;
	private readonly configOverrides: Partial<AmpAgentsConfig> | undefined;

	constructor(options: AmpAgentsExtensionOptions) {
		this.now = options.now ?? Date.now;
		this.configOverrides = options.configOverrides;
	}

	async start(cwd: string): Promise<void> {
		const config = mergeConfig(await loadAmpAgentsConfig(cwd), this.configOverrides);
		await this.state.initialize(cwd, config);
	}

	async beforeAgentStart(event: BeforeAgentStartEvent): Promise<BeforeAgentStartEventResult | undefined> {
		await this.state.rememberPiLoadedContext(event.systemPromptOptions.contextFiles ?? []);
		await this.state.activateFromPrompt(event.prompt);

		const promptAppend = this.state.renderStaticSystemPromptAppend();
		if (!promptAppend) {
			return undefined;
		}

		return {
			systemPrompt: `${event.systemPrompt}\n\n${promptAppend}`,
		};
	}

	async toolCall(event: ToolCallEvent, cwd: string): Promise<ToolCallEventResult | undefined> {
		return this.state.observeToolCall(event, cwd);
	}

	async toolResult(event: ToolResultEvent, cwd: string): Promise<void> {
		await this.state.observeToolResult(event, cwd);
	}

	async context(event: ContextEvent): Promise<AmpContextResult | undefined> {
		const guidance = this.state.renderDynamicContextMessage();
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
					timestamp: this.now(),
				},
			],
		};
	}

	reload(): Promise<void> {
		return this.state.reload();
	}

	renderList(): string {
		return this.state.renderList();
	}

	renderDebug(): string {
		return this.state.renderDebug();
	}
}

function mergeConfig(base: AmpAgentsConfig, overrides: Partial<AmpAgentsConfig> | undefined): AmpAgentsConfig {
	if (!overrides) {
		return base;
	}

	return {
		mode: overrides.mode ?? base.mode,
		stopAtHome: overrides.stopAtHome ?? base.stopAtHome,
		includeAmpSystemFiles: overrides.includeAmpSystemFiles ?? base.includeAmpSystemFiles,
		includeAmpUserFiles: overrides.includeAmpUserFiles ?? base.includeAmpUserFiles,
		triggerTools: overrides.triggerTools ?? base.triggerTools,
		enforceBeforeMutation: overrides.enforceBeforeMutation ?? base.enforceBeforeMutation,
		maxGuidanceFileBytes: overrides.maxGuidanceFileBytes ?? base.maxGuidanceFileBytes,
		maxMentionGlobMatches: overrides.maxMentionGlobMatches ?? base.maxMentionGlobMatches,
		allowAbsoluteMentionsFromProjectFiles:
			overrides.allowAbsoluteMentionsFromProjectFiles ?? base.allowAbsoluteMentionsFromProjectFiles,
		ignoredDirectories: overrides.ignoredDirectories ?? base.ignoredDirectories,
	};
}
