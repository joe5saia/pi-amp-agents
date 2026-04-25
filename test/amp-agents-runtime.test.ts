import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { registerAmpAgentsGuidance } from "../src/amp-agents-runtime.js";
import type { AmpAgentsConfig } from "../src/amp-config.js";

interface FakeNotification {
	readonly message: string;
	readonly type: "info" | "warning" | "error" | undefined;
}

interface FakeUi {
	notify(message: string, type?: "info" | "warning" | "error"): void;
}

interface FakeExtensionContext {
	readonly cwd: string;
	readonly ui: FakeUi;
}

type FakeHandler = (event: unknown, ctx: FakeExtensionContext) => Promise<unknown> | unknown;

type FakeCommandHandler = (args: string, ctx: FakeExtensionContext) => Promise<void>;

interface FakeCommand {
	readonly name: string;
	readonly description: string | undefined;
	readonly handler: FakeCommandHandler;
}

const testConfig = {
	includeAmpSystemFiles: false,
	includeAmpUserFiles: false,
	stopAtHome: false,
} satisfies Partial<AmpAgentsConfig>;

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("registerAmpAgentsGuidance", () => {
	it("injects startup guidance and registers the command through Pi", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, "AGENTS.md", "Use root guidance.\n");
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), { configOverrides: testConfig });

		await pi.emit("session_start", { type: "session_start" });
		const [result] = await pi.emit("before_agent_start", beforeAgentStartEvent());

		expect(result).toEqual({
			systemPrompt: expect.stringContaining("Use root guidance."),
		});

		await pi.runCommand("list");
		expect(pi.notifications[0]?.message).toContain("Active agent files");
		expect(pi.notifications[0]?.message).toContain(path.join(cwd, "AGENTS.md"));
	});

	it("injects directly mentioned guidance from agent files", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, "AGENTS.md", "See @docs/style.md\n");
		await writeProjectFile(cwd, "docs/style.md", "Use mentioned style guidance.\n");
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), { configOverrides: testConfig });

		await pi.emit("session_start", { type: "session_start" });
		const [result] = await pi.emit("before_agent_start", beforeAgentStartEvent());

		expect(result).toEqual({
			systemPrompt: expect.stringContaining("Use mentioned style guidance."),
		});
	});

	it("activates conditional mentioned guidance from observed paths", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, "AGENTS.md", "See @docs/typescript.md\n");
		await writeProjectFile(
			cwd,
			"docs/typescript.md",
			"---\nglobs:\n  - '*.ts'\n---\nUse mentioned TypeScript guidance.\n",
		);
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), { configOverrides: testConfig, now: () => 123 });

		await pi.emit("session_start", { type: "session_start" });
		const [beforeStartResult] = await pi.emit("before_agent_start", beforeAgentStartEvent());
		await pi.emit("tool_call", readToolCallEvent("src/App.ts"));
		const [contextResult] = await pi.emit("context", { type: "context", messages: [] });

		expect(beforeStartResult).toEqual({
			systemPrompt: expect.not.stringContaining("Use mentioned TypeScript guidance."),
		});
		expect(contextResult).toEqual({
			messages: [
				expect.objectContaining({
					customType: "amp-agents-guidance",
					content: expect.stringContaining("Use mentioned TypeScript guidance."),
					timestamp: 123,
				}),
			],
		});
	});

	it("reloads guidance through the registered command", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, "AGENTS.md", "Use initial guidance.\n");
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), { configOverrides: testConfig });

		await pi.emit("session_start", { type: "session_start" });
		await writeProjectFile(cwd, "AGENTS.md", "Use updated guidance.\n");
		await pi.runCommand("reload");
		const [result] = await pi.emit("before_agent_start", beforeAgentStartEvent());

		expect(pi.notifications[0]).toEqual({
			message: "Reloaded Amp-compatible AGENTS.md guidance.",
			type: "info",
		});
		expect(result).toEqual({
			systemPrompt: expect.stringContaining("Use updated guidance."),
		});
	});

	it("does not duplicate context files already loaded by Pi", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "Use root guidance.\n");
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), { configOverrides: testConfig });

		await pi.emit("session_start", { type: "session_start" });
		const [result] = await pi.emit(
			"before_agent_start",
			beforeAgentStartEvent({ contextFiles: [{ path: agentPath, content: "Use root guidance.\n" }] }),
		);

		expect(result).toBeUndefined();
	});

	it("activates subtree guidance from tool calls and appends it as dynamic context", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, "packages/web/AGENTS.md", "Use web guidance.\n");
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), { configOverrides: testConfig, now: () => 123 });

		await pi.emit("session_start", { type: "session_start" });
		await pi.emit("before_agent_start", beforeAgentStartEvent());
		await pi.emit("tool_call", readToolCallEvent("packages/web/src/App.ts"));
		const [result] = await pi.emit("context", { type: "context", messages: [] });

		expect(result).toEqual({
			messages: [
				expect.objectContaining({
					customType: "amp-agents-guidance",
					content: expect.stringContaining("Use web guidance."),
					timestamp: 123,
				}),
			],
		});
	});

	it("blocks mutations that activate new guidance when configured", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, "packages/web/AGENTS.md", "Use web guidance.\n");
		const pi = new FakePi(cwd);
		registerAmpAgentsGuidance(pi.asExtensionApi(), {
			configOverrides: {
				...testConfig,
				enforceBeforeMutation: true,
			},
		});

		await pi.emit("session_start", { type: "session_start" });
		const [result] = await pi.emit("tool_call", editToolCallEvent("packages/web/src/App.ts"));

		expect(result).toEqual({
			block: true,
			reason: expect.stringContaining("Additional AGENTS.md guidance applies"),
		});
	});
});

class FakePi {
	readonly notifications: FakeNotification[] = [];
	private readonly handlers = new Map<string, FakeHandler[]>();
	private readonly ui: FakeUi;
	private command: FakeCommand | undefined;

	constructor(private readonly cwd: string) {
		this.ui = {
			notify: (message, type) => {
				this.notifications.push({ message, type });
			},
		};
	}

	on(eventName: string, handler: FakeHandler): void {
		const handlers = this.handlers.get(eventName) ?? [];
		handlers.push(handler);
		this.handlers.set(eventName, handlers);
	}

	registerCommand(
		name: string,
		options: { readonly description?: string; readonly handler: FakeCommandHandler },
	): void {
		this.command = {
			name,
			description: options.description,
			handler: options.handler,
		};
	}

	async emit(eventName: string, event: unknown): Promise<unknown[]> {
		const results: unknown[] = [];
		for (const handler of this.handlers.get(eventName) ?? []) {
			results.push(await handler(event, { cwd: this.cwd, ui: this.ui }));
		}
		return results;
	}

	async runCommand(args: string): Promise<void> {
		if (!this.command) {
			throw new Error("No command was registered.");
		}
		await this.command.handler(args, { cwd: this.cwd, ui: this.ui });
	}

	asExtensionApi(): ExtensionAPI {
		// The fake implements only the ExtensionAPI members used by registerAmpAgentsGuidance.
		return this as unknown as ExtensionAPI;
	}
}

async function createTempProject(): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "pi-amp-agents-"));
	tempDirs.push(dir);
	return dir;
}

async function writeProjectFile(cwd: string, relativePath: string, content: string): Promise<string> {
	const filePath = path.join(cwd, relativePath);
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, content, "utf-8");
	return filePath;
}

function beforeAgentStartEvent(
	systemPromptOptions: Record<string, unknown> = { contextFiles: [] },
): Record<string, unknown> {
	return {
		type: "before_agent_start",
		prompt: "Help with this project.",
		systemPrompt: "System prompt.",
		systemPromptOptions,
	};
}

function readToolCallEvent(filePath: string): Record<string, unknown> {
	return {
		type: "tool_call",
		toolCallId: "read-1",
		toolName: "read",
		input: { path: filePath },
	};
}

function editToolCallEvent(filePath: string): Record<string, unknown> {
	return {
		type: "tool_call",
		toolCallId: "edit-1",
		toolName: "edit",
		input: {
			path: filePath,
			oldText: "old",
			newText: "new",
		},
	};
}
