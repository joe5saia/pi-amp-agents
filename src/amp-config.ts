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

const triggerToolValues = ["read", "edit", "write", "grep", "find", "ls"] satisfies readonly TriggerTool[];
const triggerTools: ReadonlySet<string> = new Set(triggerToolValues);

type RawConfigField = keyof RawAmpAgentsConfig;

function readMode(value: unknown, fallback: AmpMode): AmpMode {
	if (value === undefined) {
		return fallback;
	}
	if (value === "augment-pi" || value === "amp-strict") {
		return value;
	}
	throw new Error('Amp agents config field "mode" must be "augment-pi" or "amp-strict".');
}

function readBoolean(value: unknown, field: RawConfigField, fallback: boolean): boolean {
	if (value === undefined) {
		return fallback;
	}
	if (typeof value === "boolean") {
		return value;
	}
	throw new Error(`Amp agents config field "${field}" must be a boolean.`);
}

function readPositiveInteger(value: unknown, field: RawConfigField, fallback: number): number {
	if (value === undefined) {
		return fallback;
	}
	if (typeof value === "number" && Number.isInteger(value) && value > 0) {
		return value;
	}
	throw new Error(`Amp agents config field "${field}" must be a positive integer.`);
}

function readStringArray(value: unknown, field: RawConfigField, fallback: readonly string[]): readonly string[] {
	if (value === undefined) {
		return fallback;
	}
	if (Array.isArray(value) && value.every((item): item is string => typeof item === "string")) {
		return value;
	}
	throw new Error(`Amp agents config field "${field}" must be an array of strings.`);
}

function readTriggerTools(value: unknown, fallback: readonly TriggerTool[]): readonly TriggerTool[] {
	if (value === undefined) {
		return fallback;
	}
	if (Array.isArray(value) && value.every(isTriggerTool)) {
		return value;
	}
	throw new Error(
		`Amp agents config field "triggerTools" must be an array containing only: ${triggerToolValues.join(", ")}.`,
	);
}

function isTriggerTool(value: unknown): value is TriggerTool {
	return typeof value === "string" && triggerTools.has(value);
}

function isMissingConfigFileError(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function parseRawAmpAgentsConfig(rawConfig: string, configPath: string): RawAmpAgentsConfig {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawConfig);
	} catch (error: unknown) {
		throw new Error(`Failed to parse Amp agents config at ${configPath}.`, { cause: error });
	}

	if (!isRawAmpAgentsConfig(parsed)) {
		throw new Error(`Amp agents config at ${configPath} must be a JSON object.`);
	}
	return parsed;
}

function isRawAmpAgentsConfig(value: unknown): value is RawAmpAgentsConfig {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function loadAmpAgentsConfig(cwd: string): Promise<AmpAgentsConfig> {
	const configPath = path.join(cwd, ".pi", "amp-agents.json");
	let rawConfig: string;
	try {
		rawConfig = await readFile(configPath, "utf-8");
	} catch (error: unknown) {
		if (isMissingConfigFileError(error)) {
			return DEFAULT_CONFIG;
		}
		throw new Error(`Failed to read Amp agents config at ${configPath}.`, { cause: error });
	}

	const raw = parseRawAmpAgentsConfig(rawConfig, configPath);

	return {
		mode: readMode(raw.mode, DEFAULT_CONFIG.mode),
		stopAtHome: readBoolean(raw.stopAtHome, "stopAtHome", DEFAULT_CONFIG.stopAtHome),
		includeAmpSystemFiles: readBoolean(
			raw.includeAmpSystemFiles,
			"includeAmpSystemFiles",
			DEFAULT_CONFIG.includeAmpSystemFiles,
		),
		includeAmpUserFiles: readBoolean(
			raw.includeAmpUserFiles,
			"includeAmpUserFiles",
			DEFAULT_CONFIG.includeAmpUserFiles,
		),
		triggerTools: readTriggerTools(raw.triggerTools, DEFAULT_CONFIG.triggerTools),
		enforceBeforeMutation: readBoolean(
			raw.enforceBeforeMutation,
			"enforceBeforeMutation",
			DEFAULT_CONFIG.enforceBeforeMutation,
		),
		maxGuidanceFileBytes: readPositiveInteger(
			raw.maxGuidanceFileBytes,
			"maxGuidanceFileBytes",
			DEFAULT_CONFIG.maxGuidanceFileBytes,
		),
		maxMentionGlobMatches: readPositiveInteger(
			raw.maxMentionGlobMatches,
			"maxMentionGlobMatches",
			DEFAULT_CONFIG.maxMentionGlobMatches,
		),
		allowAbsoluteMentionsFromProjectFiles: readBoolean(
			raw.allowAbsoluteMentionsFromProjectFiles,
			"allowAbsoluteMentionsFromProjectFiles",
			DEFAULT_CONFIG.allowAbsoluteMentionsFromProjectFiles,
		),
		ignoredDirectories: readStringArray(
			raw.ignoredDirectories,
			"ignoredDirectories",
			DEFAULT_CONFIG.ignoredDirectories,
		),
	};
}
