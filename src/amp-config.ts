import { readFile } from "node:fs/promises";
import path from "node:path";

export type AmpMode = "augment-pi" | "amp-strict";
export type TriggerTool = "read" | "edit" | "write" | "grep" | "find" | "ls";

export interface AmpAgentsConfig {
	readonly mode: AmpMode;
	readonly stopAtHome: boolean;
	readonly includeAmpSystemFiles: boolean;
	readonly includeAmpUserFiles: boolean;
	readonly triggerTools: readonly TriggerTool[];
	readonly enforceBeforeMutation: boolean;
	readonly maxGuidanceFileBytes: number;
	readonly maxMentionGlobMatches: number;
	readonly allowAbsoluteMentionsFromProjectFiles: boolean;
	readonly ignoredDirectories: readonly string[];
}

const DEFAULT_CONFIG: AmpAgentsConfig = {
	mode: "augment-pi",
	stopAtHome: true,
	includeAmpSystemFiles: true,
	includeAmpUserFiles: true,
	triggerTools: ["read", "edit", "write", "grep"],
	enforceBeforeMutation: false,
	maxGuidanceFileBytes: 65_536,
	maxMentionGlobMatches: 100,
	allowAbsoluteMentionsFromProjectFiles: true,
	ignoredDirectories: [".git", "node_modules", ".pi", "dist", "build"],
};

interface RawAmpAgentsConfig {
	readonly mode?: unknown;
	readonly stopAtHome?: unknown;
	readonly includeAmpSystemFiles?: unknown;
	readonly includeAmpUserFiles?: unknown;
	readonly triggerTools?: unknown;
	readonly enforceBeforeMutation?: unknown;
	readonly maxGuidanceFileBytes?: unknown;
	readonly maxMentionGlobMatches?: unknown;
	readonly allowAbsoluteMentionsFromProjectFiles?: unknown;
	readonly ignoredDirectories?: unknown;
}

const triggerTools = new Set<TriggerTool>(["read", "edit", "write", "grep", "find", "ls"]);

function readBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function readPositiveInteger(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function readStringArray(value: unknown, fallback: readonly string[]): readonly string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : fallback;
}

function readTriggerTools(value: unknown, fallback: readonly TriggerTool[]): readonly TriggerTool[] {
	if (!Array.isArray(value)) {
		return fallback;
	}
	const parsed = value.filter(
		(item): item is TriggerTool => typeof item === "string" && triggerTools.has(item as TriggerTool),
	);
	return parsed.length > 0 ? parsed : fallback;
}

export async function loadAmpAgentsConfig(cwd: string): Promise<AmpAgentsConfig> {
	const configPath = path.join(cwd, ".pi", "amp-agents.json");
	let raw: RawAmpAgentsConfig;
	try {
		raw = JSON.parse(await readFile(configPath, "utf-8")) as RawAmpAgentsConfig;
	} catch (error: unknown) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return DEFAULT_CONFIG;
		}
		return DEFAULT_CONFIG;
	}

	return {
		mode: raw.mode === "amp-strict" ? "amp-strict" : "augment-pi",
		stopAtHome: readBoolean(raw.stopAtHome, DEFAULT_CONFIG.stopAtHome),
		includeAmpSystemFiles: readBoolean(raw.includeAmpSystemFiles, DEFAULT_CONFIG.includeAmpSystemFiles),
		includeAmpUserFiles: readBoolean(raw.includeAmpUserFiles, DEFAULT_CONFIG.includeAmpUserFiles),
		triggerTools: readTriggerTools(raw.triggerTools, DEFAULT_CONFIG.triggerTools),
		enforceBeforeMutation: readBoolean(raw.enforceBeforeMutation, DEFAULT_CONFIG.enforceBeforeMutation),
		maxGuidanceFileBytes: readPositiveInteger(raw.maxGuidanceFileBytes, DEFAULT_CONFIG.maxGuidanceFileBytes),
		maxMentionGlobMatches: readPositiveInteger(raw.maxMentionGlobMatches, DEFAULT_CONFIG.maxMentionGlobMatches),
		allowAbsoluteMentionsFromProjectFiles: readBoolean(
			raw.allowAbsoluteMentionsFromProjectFiles,
			DEFAULT_CONFIG.allowAbsoluteMentionsFromProjectFiles,
		),
		ignoredDirectories: readStringArray(raw.ignoredDirectories, DEFAULT_CONFIG.ignoredDirectories),
	};
}
