import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isToolCallEventType, type ToolCallEvent, type ToolResultEvent } from "@mariozechner/pi-coding-agent";
import type { AmpAgentsConfig } from "./amp-config.js";
import {
	createMentionedGuidanceCatalog,
	type MentionedGuidanceCatalog,
	type MentionedGuidanceSnapshot,
	type MentionSourceTrust,
} from "./amp-mentioned-guidance.js";

const AGENT_CANDIDATES = ["AGENTS.md", "AGENT.md", "CLAUDE.md"] as const;

type AgentScope = "system" | "user" | "ancestor" | "cwd" | "subtree";

export interface AgentFile {
	readonly path: string;
	readonly dir: string;
	readonly scope: AgentScope;
	active: boolean;
	content: string;
}

interface AgentGuidanceFile {
	readonly id: string;
	readonly path: string;
	readonly dir: string;
	readonly kind: "agent";
	rawContent: string;
	body: string;
	active: boolean;
	activationReason?: string;
}

interface ContextFile {
	readonly path: string;
	readonly content: string;
}

interface RenderableGuidanceFile {
	readonly path: string;
	readonly body: string;
	readonly active: boolean;
	readonly activationReason?: string;
}

export class AmpGuidanceState {
	private cwd = "";
	private config: AmpAgentsConfig | undefined;
	private mentionedGuidance: MentionedGuidanceCatalog | undefined;
	private readonly activeAgentFiles = new Map<string, AgentFile>();
	private readonly guidanceFiles = new Map<string, AgentGuidanceFile>();
	private readonly piLoadedContextPaths = new Set<string>();
	private readonly observedPaths = new Set<string>();
	private readonly diagnostics: string[] = [];
	private promptBaselinePaths = new Set<string>();

	async initialize(cwd: string, config: AmpAgentsConfig): Promise<void> {
		this.cwd = path.resolve(cwd);
		this.config = config;
		this.mentionedGuidance = createMentionedGuidanceCatalog({
			cwd: this.cwd,
			maxGuidanceFileBytes: config.maxGuidanceFileBytes,
			maxMentionGlobMatches: config.maxMentionGlobMatches,
			allowAbsoluteMentionsFromProjectFiles: config.allowAbsoluteMentionsFromProjectFiles,
			ignoredDirectories: config.ignoredDirectories,
		});
		this.activeAgentFiles.clear();
		this.guidanceFiles.clear();
		this.piLoadedContextPaths.clear();
		this.observedPaths.clear();
		this.diagnostics.length = 0;
		this.promptBaselinePaths.clear();

		await this.loadStartupAgentFiles();
	}

	async rememberPiLoadedContext(contextFiles: readonly ContextFile[]): Promise<void> {
		for (const contextFile of contextFiles) {
			this.piLoadedContextPaths.add(await normalizeExistingPath(contextFile.path));
		}
		if (this.config?.mode === "amp-strict" && contextFiles.length > 0) {
			this.diagnostics.push(
				"amp-strict mode is enabled, but Pi context files are present. Start Pi with --no-context-files for strict Amp parity.",
			);
		}
	}

	async activateFromPrompt(prompt: string): Promise<void> {
		const candidatePaths = this.extractPromptPaths(prompt);
		for (const candidatePath of candidatePaths) {
			await this.activateForPath(candidatePath);
		}
		this.promptBaselinePaths = new Set(this.renderableGuidanceFiles().map((file) => file.path));
	}

	renderStaticSystemPromptAppend(): string | undefined {
		return this.renderGuidance(this.renderableGuidanceFiles());
	}

	renderDynamicContextMessage(): string | undefined {
		const newFiles = this.renderableGuidanceFiles().filter((file) => !this.promptBaselinePaths.has(file.path));
		return this.renderGuidance(newFiles);
	}

	async observeToolCall(event: ToolCallEvent, cwd: string): Promise<{ block: boolean; reason?: string } | undefined> {
		const config = this.requireConfig();
		const observedPath = this.getPathFromToolCall(event);
		if (!observedPath) {
			return undefined;
		}
		const resolvedPath = path.resolve(cwd, observedPath);
		const before = this.renderableGuidanceFiles().length;
		await this.activateForPath(resolvedPath);
		const after = this.renderableGuidanceFiles().length;
		const isMutation = isToolCallEventType("edit", event) || isToolCallEventType("write", event);
		if (config.enforceBeforeMutation && isMutation && after > before) {
			return {
				block: true,
				reason:
					"Additional AGENTS.md guidance applies to this path. It has been loaded; retry after reviewing the updated guidance.",
			};
		}
		return undefined;
	}

	async observeToolResult(event: ToolResultEvent, cwd: string): Promise<void> {
		if (event.toolName !== "grep") {
			return;
		}
		const inputPath = typeof event.input.path === "string" ? event.input.path : undefined;
		if (inputPath) {
			await this.activateForPath(path.resolve(cwd, inputPath));
		}
	}

	async reload(): Promise<void> {
		const config = this.requireConfig();
		const observedPaths = Array.from(this.observedPaths);
		await this.initialize(this.cwd, config);
		for (const observedPath of observedPaths) {
			await this.activateForPath(observedPath);
		}
	}

	renderList(): string {
		const mentionedSnapshot = this.mentionedSnapshot();
		const activeAgents = Array.from(this.activeAgentFiles.values()).filter((file) => file.active);
		const activeMentioned = mentionedSnapshot.files.filter((file) => file.active);
		const pendingMentioned = mentionedSnapshot.files.filter((file) => !file.active);
		const diagnostics = [...this.diagnostics, ...mentionedSnapshot.diagnostics];
		const lines = ["# Amp-compatible AGENTS.md guidance", ""];
		lines.push("## Active agent files", ...formatPaths(activeAgents.map((file) => `${file.path} (${file.scope})`)));
		lines.push("", "## Active mentioned files", ...formatPaths(activeMentioned.map((file) => file.path)));
		lines.push(
			"",
			"## Pending mentioned files",
			...formatPaths(
				pendingMentioned.map(
					(file) => `${file.path} (${file.globs.map((glob) => glob.matcherPattern).join(", ")})`,
				),
			),
		);
		lines.push("", "## Last observed paths", ...formatPaths(Array.from(this.observedPaths).slice(-20)));
		lines.push("", "## Diagnostics", ...formatPaths(diagnostics));
		return lines.join("\n");
	}

	renderDebug(): string {
		const lines = ["# Amp-compatible AGENTS.md debug", ""];
		for (const file of this.mentionedSnapshot().files) {
			lines.push(`## ${file.path}`, `active: ${file.active ? "yes" : "no"}`);
			if (file.activationReason) {
				lines.push(`reason: ${file.activationReason}`);
			}
			if (file.globs.length > 0) {
				lines.push("globs:", ...file.globs.map((glob) => `- ${glob.matcherPattern} (base: ${glob.baseDir})`));
			}
			lines.push("");
		}
		return lines.join("\n");
	}

	private async loadStartupAgentFiles(): Promise<void> {
		const config = this.requireConfig();
		if (config.includeAmpSystemFiles) {
			await this.loadAgentFileIfExists("/etc/ampcode/AGENTS.md", "system");
			await this.loadAgentFileIfExists("/Library/Application Support/ampcode/AGENTS.md", "system");
			if (process.env.ProgramData) {
				await this.loadAgentFileIfExists(path.join(process.env.ProgramData, "ampcode", "AGENTS.md"), "system");
			}
		}
		if (config.includeAmpUserFiles) {
			await this.loadAgentFileIfExists(path.join(homedir(), ".config", "amp", "AGENTS.md"), "user");
			await this.loadAgentFileIfExists(path.join(homedir(), ".config", "AGENTS.md"), "user");
		}
		for (const dir of this.ancestorDirsForStartup()) {
			const scope: AgentScope = dir === this.cwd ? "cwd" : "ancestor";
			await this.loadFirstAgentFileFromDir(dir, scope);
		}
	}

	private ancestorDirsForStartup(): string[] {
		const config = this.requireConfig();
		const dirs: string[] = [];
		const home = path.resolve(homedir());
		let current = this.cwd;
		while (true) {
			dirs.unshift(current);
			if (config.stopAtHome && current === home) {
				break;
			}
			const parent = path.dirname(current);
			if (parent === current) {
				break;
			}
			current = parent;
		}
		return dirs;
	}

	private async activateForPath(filePath: string): Promise<void> {
		const normalizedPath = path.resolve(filePath);
		this.observedPaths.add(normalizedPath);
		await this.loadSubtreeAgentFiles(normalizedPath);
		this.requireMentionedGuidance().observePath(normalizedPath);
	}

	private async loadSubtreeAgentFiles(filePath: string): Promise<void> {
		const targetDir = await this.directoryForPath(filePath);
		const relative = path.relative(this.cwd, targetDir);
		if (relative.startsWith("..") || path.isAbsolute(relative)) {
			return;
		}
		let current = this.cwd;
		await this.loadFirstAgentFileFromDir(current, "cwd");
		for (const segment of relative.split(path.sep).filter(Boolean)) {
			current = path.join(current, segment);
			if (this.isIgnored(current)) {
				break;
			}
			await this.loadFirstAgentFileFromDir(current, "subtree");
		}
	}

	private async loadFirstAgentFileFromDir(dir: string, scope: AgentScope): Promise<void> {
		for (const candidate of AGENT_CANDIDATES) {
			const filePath = path.join(dir, candidate);
			if (await isReadableFile(filePath)) {
				await this.loadAgentFileIfExists(filePath, scope);
				return;
			}
		}
	}

	private async loadAgentFileIfExists(filePath: string, scope: AgentScope): Promise<void> {
		if (!(await isReadableFile(filePath))) {
			return;
		}
		const normalizedPath = await normalizeExistingPath(filePath);
		if (this.activeAgentFiles.has(normalizedPath)) {
			return;
		}
		const content = await this.readGuidanceContent(normalizedPath);
		if (!content) {
			return;
		}
		this.activeAgentFiles.set(normalizedPath, {
			path: normalizedPath,
			dir: path.dirname(normalizedPath),
			scope,
			active: true,
			content,
		});
		this.upsertAgentGuidance(normalizedPath, content);
		await this.requireMentionedGuidance().indexAgentFile({
			path: normalizedPath,
			content,
			trust: mentionSourceTrustForScope(scope),
		});
	}

	private upsertAgentGuidance(filePath: string, content: string): void {
		const existing = this.guidanceFiles.get(filePath);
		if (existing) {
			existing.rawContent = content;
			existing.body = content;
			existing.active = true;
			return;
		}
		this.guidanceFiles.set(filePath, {
			id: filePath,
			path: filePath,
			dir: path.dirname(filePath),
			kind: "agent",
			rawContent: content,
			body: content,
			active: true,
		});
	}

	private async readGuidanceContent(filePath: string): Promise<string | undefined> {
		const config = this.requireConfig();
		try {
			const stats = await stat(filePath);
			if (stats.size > config.maxGuidanceFileBytes) {
				this.diagnostics.push(`Skipping ${filePath}: exceeds maxGuidanceFileBytes (${stats.size} bytes).`);
				return undefined;
			}
			return await readFile(filePath, "utf-8");
		} catch (error: unknown) {
			this.diagnostics.push(`Could not read ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}

	private getPathFromToolCall(event: ToolCallEvent): string | undefined {
		const config = this.requireConfig();
		if (isToolCallEventType("read", event) && config.triggerTools.includes("read")) {
			return event.input.path;
		}
		if (isToolCallEventType("edit", event) && config.triggerTools.includes("edit")) {
			return event.input.path;
		}
		if (isToolCallEventType("write", event) && config.triggerTools.includes("write")) {
			return event.input.path;
		}
		if (isToolCallEventType("grep", event) && config.triggerTools.includes("grep")) {
			return event.input.path;
		}
		if (isToolCallEventType("find", event) && config.triggerTools.includes("find")) {
			return event.input.path;
		}
		if (isToolCallEventType("ls", event) && config.triggerTools.includes("ls")) {
			return event.input.path;
		}
		return undefined;
	}

	private renderableGuidanceFiles(): RenderableGuidanceFile[] {
		const files: RenderableGuidanceFile[] = [];
		const seenPaths = new Set<string>();
		for (const file of [...this.guidanceFiles.values(), ...this.mentionedSnapshot().files]) {
			if (!file.active || seenPaths.has(file.path)) {
				continue;
			}
			if (this.config?.mode !== "amp-strict" && this.piLoadedContextPaths.has(file.path)) {
				continue;
			}
			seenPaths.add(file.path);
			files.push(file);
		}
		return files;
	}

	private renderGuidance(files: readonly RenderableGuidanceFile[]): string | undefined {
		if (files.length === 0) {
			return undefined;
		}
		const lines = [
			"# Amp-Compatible Agent Guidance",
			"",
			"The following guidance files apply to the current task. Later, more specific files override earlier general guidance.",
		];
		for (const file of files) {
			lines.push("", `## ${file.path}`);
			if (file.activationReason) {
				lines.push(`Applies because ${file.activationReason}.`, "");
			}
			lines.push(file.body.trim());
		}
		return lines.join("\n").trim();
	}

	private extractPromptPaths(prompt: string): string[] {
		const matches = prompt.match(/(?:^|\s)([./~]?[\w.-]+(?:\/[\w.@-]+)+)/g) ?? [];
		return matches
			.map((match) => path.resolve(this.cwd, match.trim()))
			.filter((filePath) => !this.isIgnored(filePath));
	}

	private async directoryForPath(filePath: string): Promise<string> {
		try {
			const stats = await stat(filePath);
			return stats.isDirectory() ? filePath : path.dirname(filePath);
		} catch {
			return path.extname(filePath) ? path.dirname(filePath) : filePath;
		}
	}

	private isIgnored(filePath: string): boolean {
		const config = this.requireConfig();
		const parts = path.resolve(filePath).split(path.sep);
		return parts.some((part) => config.ignoredDirectories.includes(part));
	}

	private mentionedSnapshot(): MentionedGuidanceSnapshot {
		return this.requireMentionedGuidance().snapshot();
	}

	private requireConfig(): AmpAgentsConfig {
		if (!this.config) {
			throw new Error("AmpGuidanceState is not initialized.");
		}
		return this.config;
	}

	private requireMentionedGuidance(): MentionedGuidanceCatalog {
		if (!this.mentionedGuidance) {
			throw new Error("AmpGuidanceState is not initialized.");
		}
		return this.mentionedGuidance;
	}
}

function mentionSourceTrustForScope(scope: AgentScope): MentionSourceTrust {
	return scope === "system" || scope === "user" ? "local" : "project";
}

async function isReadableFile(filePath: string): Promise<boolean> {
	try {
		await access(filePath, constants.R_OK);
		const stats = await stat(filePath);
		return stats.isFile();
	} catch {
		return false;
	}
}

async function normalizeExistingPath(filePath: string): Promise<string> {
	try {
		return await realpath(filePath);
	} catch {
		return path.resolve(filePath);
	}
}

function formatPaths(paths: readonly string[]): string[] {
	return paths.length === 0 ? ["- none"] : paths.map((entry) => `- ${entry}`);
}

export function createAmpGuidanceState(): AmpGuidanceState {
	return new AmpGuidanceState();
}
