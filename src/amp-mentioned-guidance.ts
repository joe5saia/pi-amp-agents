import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseFrontmatter } from "@mariozechner/pi-coding-agent";
import fg from "fast-glob";
import { Minimatch } from "minimatch";

export type MentionSourceTrust = "project" | "local";

export interface AgentMentionSource {
	readonly path: string;
	readonly content: string;
	readonly trust: MentionSourceTrust;
}

export interface GuidanceGlob {
	readonly raw: string;
	readonly matcherPattern: string;
	readonly baseDir: string;
}

export interface MentionResolution {
	readonly raw: string;
	readonly sourcePath: string;
	readonly resolvedPaths: readonly string[];
	readonly diagnostics: readonly string[];
}

export interface MentionedGuidanceFile {
	readonly path: string;
	readonly sourceAgentPaths: readonly string[];
	readonly rawContent: string;
	readonly body: string;
	readonly globs: readonly GuidanceGlob[];
	readonly alwaysInclude: boolean;
	readonly active: boolean;
	readonly activationReason?: string;
}

export interface MentionedGuidanceChanges {
	readonly filesAdded: readonly MentionedGuidanceFile[];
	readonly filesActivated: readonly MentionedGuidanceFile[];
	readonly diagnostics: readonly string[];
}

export interface MentionedGuidanceSnapshot {
	readonly files: readonly MentionedGuidanceFile[];
	readonly mentions: readonly MentionResolution[];
	readonly diagnostics: readonly string[];
}

export interface MentionedGuidanceOptions {
	readonly cwd: string;
	readonly maxGuidanceFileBytes: number;
	readonly maxMentionGlobMatches: number;
	readonly allowAbsoluteMentionsFromProjectFiles: boolean;
	readonly ignoredDirectories: readonly string[];
}

export interface MentionedGuidanceCatalog {
	indexAgentFile(source: AgentMentionSource): Promise<MentionedGuidanceChanges>;
	observePath(filePath: string): MentionedGuidanceChanges;
	snapshot(): MentionedGuidanceSnapshot;
}

interface RawMention {
	readonly token: string;
	readonly line: number;
	readonly column: number;
}

interface MentionedGuidanceFrontmatter extends Record<string, unknown> {
	readonly globs?: string | readonly string[];
}

interface ParsedMentionedGuidanceFile {
	readonly path: string;
	readonly sourceAgentPath: string;
	readonly rawContent: string;
	readonly body: string;
	readonly globs: readonly GuidanceGlob[];
	readonly alwaysInclude: boolean;
}

interface LoadedAgentMentions {
	readonly mentions: readonly MentionResolution[];
	readonly files: readonly ParsedMentionedGuidanceFile[];
	readonly diagnostics: readonly string[];
}

interface GlobMatch {
	readonly glob: GuidanceGlob;
	readonly relativePath: string;
}

interface MutableMentionedGuidanceFile {
	readonly path: string;
	readonly sourceAgentPaths: string[];
	readonly rawContent: string;
	readonly body: string;
	readonly globs: readonly GuidanceGlob[];
	readonly alwaysInclude: boolean;
	active: boolean;
	activationReason?: string;
}

const mentionPattern = /(^|[\s([{<])@((?:~\/|\/|\.\.?\/|[A-Za-z0-9._-]+\/)[^\s)\]}>,;:'"]+)/g;
const trailingPunctuation = /[.!?]+$/;

export function createMentionedGuidanceCatalog(options: MentionedGuidanceOptions): MentionedGuidanceCatalog {
	const loader = new LocalMentionedGuidanceLoader(options);
	const engine = new MentionedGuidanceEngine();
	return new DefaultMentionedGuidanceCatalog(loader, engine);
}

class DefaultMentionedGuidanceCatalog implements MentionedGuidanceCatalog {
	constructor(
		private readonly loader: LocalMentionedGuidanceLoader,
		private readonly engine: MentionedGuidanceEngine,
	) {}

	async indexAgentFile(source: AgentMentionSource): Promise<MentionedGuidanceChanges> {
		const loaded = await this.loader.loadAgentMentions(source);
		return this.engine.registerLoadedAgentMentions(loaded);
	}

	observePath(filePath: string): MentionedGuidanceChanges {
		return this.engine.observePath(filePath);
	}

	snapshot(): MentionedGuidanceSnapshot {
		return this.engine.snapshot();
	}
}

class MentionedGuidanceEngine {
	private readonly files = new Map<string, MutableMentionedGuidanceFile>();
	private readonly observedPaths = new Set<string>();
	private readonly mentions: MentionResolution[] = [];
	private readonly diagnostics: string[] = [];

	registerLoadedAgentMentions(loaded: LoadedAgentMentions): MentionedGuidanceChanges {
		const filesAdded: MentionedGuidanceFile[] = [];
		const filesActivated: MentionedGuidanceFile[] = [];

		this.mentions.push(...loaded.mentions);
		this.diagnostics.push(...loaded.diagnostics);

		for (const parsedFile of loaded.files) {
			const existing = this.files.get(parsedFile.path);
			if (existing) {
				addSourceAgentPath(existing, parsedFile.sourceAgentPath);
				continue;
			}

			const file = this.createFile(parsedFile);
			this.files.set(file.path, file);
			filesAdded.push(snapshotFile(file));

			if (file.active) {
				filesActivated.push(snapshotFile(file));
			}
		}

		return {
			filesAdded,
			filesActivated,
			diagnostics: loaded.diagnostics,
		};
	}

	observePath(filePath: string): MentionedGuidanceChanges {
		const observedPath = path.resolve(filePath);
		this.observedPaths.add(observedPath);
		const filesActivated: MentionedGuidanceFile[] = [];

		for (const file of this.files.values()) {
			if (file.active || file.alwaysInclude) {
				continue;
			}

			const match = matchGuidanceGlobs(file.globs, observedPath);
			if (!match) {
				continue;
			}

			file.active = true;
			file.activationReason = `${observedPath} matched ${match.glob.matcherPattern}`;
			filesActivated.push(snapshotFile(file));
		}

		return {
			filesAdded: [],
			filesActivated,
			diagnostics: [],
		};
	}

	snapshot(): MentionedGuidanceSnapshot {
		return {
			files: Array.from(this.files.values()).map(snapshotFile),
			mentions: this.mentions.map(snapshotMention),
			diagnostics: [...this.diagnostics],
		};
	}

	private createFile(parsedFile: ParsedMentionedGuidanceFile): MutableMentionedGuidanceFile {
		const file: MutableMentionedGuidanceFile = {
			path: parsedFile.path,
			sourceAgentPaths: [parsedFile.sourceAgentPath],
			rawContent: parsedFile.rawContent,
			body: parsedFile.body,
			globs: parsedFile.globs,
			alwaysInclude: parsedFile.alwaysInclude,
			active: parsedFile.alwaysInclude,
		};

		if (parsedFile.alwaysInclude) {
			file.activationReason = `Mentioned by ${parsedFile.sourceAgentPath}`;
			return file;
		}

		for (const observedPath of this.observedPaths) {
			const match = matchGuidanceGlobs(parsedFile.globs, observedPath);
			if (match) {
				file.active = true;
				file.activationReason = `${observedPath} matched ${match.glob.matcherPattern}`;
				break;
			}
		}

		return file;
	}
}

class LocalMentionedGuidanceLoader {
	private readonly cwd: string;

	constructor(private readonly options: MentionedGuidanceOptions) {
		this.cwd = path.resolve(options.cwd);
	}

	async loadAgentMentions(source: AgentMentionSource): Promise<LoadedAgentMentions> {
		const normalizedSourcePath = await normalizeExistingPath(source.path);
		const normalizedSource: AgentMentionSource = {
			path: normalizedSourcePath,
			content: source.content,
			trust: source.trust,
		};
		const mentions: MentionResolution[] = [];
		const files: ParsedMentionedGuidanceFile[] = [];
		const diagnostics: string[] = [];
		const loadedPaths = new Set<string>();

		for (const rawMention of parseMentions(normalizedSource.content)) {
			const mention = await this.resolveMention(normalizedSource, rawMention);
			mentions.push(mention);
			diagnostics.push(...mention.diagnostics);

			for (const resolvedPath of mention.resolvedPaths) {
				const loadedFile = await this.loadMentionedGuidance(resolvedPath, normalizedSource.path, diagnostics);
				if (!loadedFile || loadedPaths.has(loadedFile.path)) {
					continue;
				}
				loadedPaths.add(loadedFile.path);
				files.push(loadedFile);
			}
		}

		return { mentions, files, diagnostics };
	}

	private async resolveMention(source: AgentMentionSource, mention: RawMention): Promise<MentionResolution> {
		const diagnostics: string[] = [];
		const isLocalPathMention = isLocalMention(mention.token);
		if (source.trust === "project" && isLocalPathMention && !this.options.allowAbsoluteMentionsFromProjectFiles) {
			diagnostics.push(`Blocked local mention ${mention.token} in ${source.path}:${mention.line}`);
			return {
				raw: mention.token,
				sourcePath: source.path,
				resolvedPaths: [],
				diagnostics,
			};
		}

		if (source.trust === "project" && isLocalPathMention) {
			diagnostics.push(`Security note: ${source.path} mentions local path ${mention.token}`);
		}

		const resolvedPattern = resolveMentionToken(mention.token, source.path);
		const resolvedPaths = containsGlobMagic(mention.token)
			? await this.expandMentionGlob(resolvedPattern, source.path, diagnostics)
			: [resolvedPattern];

		return {
			raw: mention.token,
			sourcePath: source.path,
			resolvedPaths,
			diagnostics,
		};
	}

	private async expandMentionGlob(pattern: string, sourcePath: string, diagnostics: string[]): Promise<string[]> {
		const matches = (
			await fg(toFastGlobPattern(pattern), {
				dot: true,
				onlyFiles: true,
				unique: true,
				absolute: true,
				suppressErrors: true,
				ignore: this.options.ignoredDirectories.map((dir) => `**/${dir}/**`),
			})
		)
			.map((match) => path.resolve(match))
			.sort();

		if (matches.length > this.options.maxMentionGlobMatches) {
			diagnostics.push(
				`${sourcePath} mention ${pattern} matched ${matches.length} files; using first ${this.options.maxMentionGlobMatches}.`,
			);
		}

		return matches.slice(0, this.options.maxMentionGlobMatches);
	}

	private async loadMentionedGuidance(
		filePath: string,
		sourceAgentPath: string,
		diagnostics: string[],
	): Promise<ParsedMentionedGuidanceFile | undefined> {
		if (!(await isReadableFile(filePath))) {
			diagnostics.push(`Mentioned file does not exist or is unreadable: ${filePath}`);
			return undefined;
		}

		const normalizedPath = await normalizeExistingPath(filePath);
		const rawContent = await this.readGuidanceContent(normalizedPath, diagnostics);
		if (!rawContent) {
			return undefined;
		}

		const parsed = parseFrontmatter<MentionedGuidanceFrontmatter>(rawContent);
		const globs = normalizeAmpGlobs(normalizeGlobs(parsed.frontmatter.globs), path.dirname(normalizedPath), this.cwd);

		return {
			path: normalizedPath,
			sourceAgentPath,
			rawContent,
			body: parsed.body.trim(),
			globs,
			alwaysInclude: globs.length === 0,
		};
	}

	private async readGuidanceContent(filePath: string, diagnostics: string[]): Promise<string | undefined> {
		try {
			const stats = await stat(filePath);
			if (stats.size > this.options.maxGuidanceFileBytes) {
				diagnostics.push(`Skipping ${filePath}: exceeds maxGuidanceFileBytes (${stats.size} bytes).`);
				return undefined;
			}
			return await readFile(filePath, "utf-8");
		} catch (error: unknown) {
			diagnostics.push(`Could not read ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}
}

function parseMentions(markdown: string): RawMention[] {
	const mentions: RawMention[] = [];
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	let inFence = false;
	let fenceMarker: "```" | "~~~" | undefined;

	for (const [index, line] of lines.entries()) {
		const fenceMatch = /^\s{0,3}(```|~~~)/.exec(line);
		if (fenceMatch) {
			const marker = fenceMatch[1] === "~~~" ? "~~~" : "```";
			if (!inFence) {
				inFence = true;
				fenceMarker = marker;
			} else if (fenceMarker === marker) {
				inFence = false;
				fenceMarker = undefined;
			}
			continue;
		}

		if (inFence) {
			continue;
		}

		mentionPattern.lastIndex = 0;
		let match = mentionPattern.exec(line);
		while (match) {
			const prefix = match[1] ?? "";
			const rawToken = match[2] ?? "";
			const token = rawToken.replace(trailingPunctuation, "");
			if (token.length > 0 && !isLikelyPackageMention(token)) {
				mentions.push({
					token,
					line: index + 1,
					column: match.index + prefix.length + 1,
				});
			}
			match = mentionPattern.exec(line);
		}
	}

	return mentions;
}

function isLikelyPackageMention(token: string): boolean {
	if (token.startsWith("./") || token.startsWith("../") || token.startsWith("~/") || token.startsWith("/")) {
		return false;
	}
	const parts = token.split("/");
	return parts.length === 2 && !/[.*?{[!]/.test(token) && !parts[1]?.includes(".");
}

function resolveMentionToken(token: string, sourcePath: string): string {
	if (token === "~") {
		return homedir();
	}
	if (token.startsWith("~/")) {
		return path.join(homedir(), token.slice(2));
	}
	if (token.startsWith("/")) {
		return token;
	}
	return path.resolve(path.dirname(sourcePath), token);
}

function containsGlobMagic(token: string): boolean {
	return /[*?{[!]/.test(token);
}

function isLocalMention(token: string): boolean {
	return path.isAbsolute(token) || token.startsWith("~/");
}

function normalizeGlobs(globs: string | readonly string[] | undefined): string[] {
	if (Array.isArray(globs)) {
		return globs.filter((glob) => glob.trim().length > 0);
	}
	return typeof globs === "string" && globs.trim().length > 0 ? [globs] : [];
}

function normalizeAmpGlobs(globs: readonly string[], mentionedFileDir: string, cwd: string): GuidanceGlob[] {
	return globs.map((glob) => normalizeAmpGlob(glob, mentionedFileDir, cwd));
}

function normalizeAmpGlob(glob: string, mentionedFileDir: string, cwd: string): GuidanceGlob {
	const trimmed = glob.trim();
	if (trimmed.startsWith("./")) {
		return {
			raw: glob,
			baseDir: mentionedFileDir,
			matcherPattern: toPosixPath(trimmed.slice(2)),
		};
	}

	if (trimmed.startsWith("../")) {
		return {
			raw: glob,
			baseDir: mentionedFileDir,
			matcherPattern: toPosixPath(trimmed),
		};
	}

	if (trimmed.startsWith("/")) {
		return {
			raw: glob,
			baseDir: path.parse(path.resolve(cwd)).root,
			matcherPattern: toPosixPath(trimmed.slice(1)),
		};
	}

	return {
		raw: glob,
		baseDir: cwd,
		matcherPattern: trimmed.startsWith("**/") ? toPosixPath(trimmed) : `**/${toPosixPath(trimmed)}`,
	};
}

function matchGuidanceGlobs(globs: readonly GuidanceGlob[], observedPath: string): GlobMatch | undefined {
	const absoluteObservedPath = path.resolve(observedPath);
	for (const glob of globs) {
		const relativePath = toPosixPath(path.relative(glob.baseDir, absoluteObservedPath));
		if (relativePath.startsWith("../") && !glob.matcherPattern.startsWith("../")) {
			continue;
		}
		if (relativePath === ".." && glob.matcherPattern !== "..") {
			continue;
		}

		const matcher = new Minimatch(glob.matcherPattern, {
			dot: true,
			matchBase: false,
			nocase: process.platform === "win32",
		});
		if (matcher.match(relativePath)) {
			return { glob, relativePath };
		}
	}
	return undefined;
}

function addSourceAgentPath(file: MutableMentionedGuidanceFile, sourceAgentPath: string): void {
	if (!file.sourceAgentPaths.includes(sourceAgentPath)) {
		file.sourceAgentPaths.push(sourceAgentPath);
	}
}

function snapshotFile(file: MutableMentionedGuidanceFile): MentionedGuidanceFile {
	return {
		path: file.path,
		sourceAgentPaths: [...file.sourceAgentPaths],
		rawContent: file.rawContent,
		body: file.body,
		globs: file.globs.map((glob) => ({ ...glob })),
		alwaysInclude: file.alwaysInclude,
		active: file.active,
		...(file.activationReason ? { activationReason: file.activationReason } : {}),
	};
}

function snapshotMention(mention: MentionResolution): MentionResolution {
	return {
		raw: mention.raw,
		sourcePath: mention.sourcePath,
		resolvedPaths: [...mention.resolvedPaths],
		diagnostics: [...mention.diagnostics],
	};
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

function toFastGlobPattern(pattern: string): string {
	return pattern.split(path.sep).join("/");
}

function toPosixPath(filePath: string): string {
	return filePath.split(path.sep).join("/");
}
