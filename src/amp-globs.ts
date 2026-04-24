import path from "node:path";
import { Minimatch } from "minimatch";

export interface GuidanceGlob {
	readonly raw: string;
	readonly matcherPattern: string;
	readonly baseDir: string;
}

export interface GlobMatch {
	readonly glob: GuidanceGlob;
	readonly relativePath: string;
}

export function toPosixPath(filePath: string): string {
	return filePath.split(path.sep).join("/");
}

export function normalizeAmpGlob(glob: string, mentionedFileDir: string, cwd: string): GuidanceGlob {
	const trimmed = glob.trim();
	if (trimmed.startsWith("./") || trimmed.startsWith("../")) {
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
		matcherPattern: `**/${toPosixPath(trimmed)}`,
	};
}

export function normalizeAmpGlobs(globs: readonly string[], mentionedFileDir: string, cwd: string): GuidanceGlob[] {
	return globs.map((glob) => normalizeAmpGlob(glob, mentionedFileDir, cwd));
}

export function matchGuidanceGlobs(globs: readonly GuidanceGlob[], observedPath: string): GlobMatch | undefined {
	const absoluteObservedPath = path.resolve(observedPath);
	for (const glob of globs) {
		const relativePath = toPosixPath(path.relative(glob.baseDir, absoluteObservedPath));
		if (relativePath.startsWith("../") || relativePath === "..") {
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
