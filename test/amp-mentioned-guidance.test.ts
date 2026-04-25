import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMentionedGuidanceCatalog, type MentionedGuidanceOptions } from "../src/amp-mentioned-guidance.js";

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("MentionedGuidanceCatalog", () => {
	it("activates directly mentioned guidance immediately", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "See @docs/style.md\n");
		const docPath = await writeProjectFile(cwd, "docs/style.md", "Use style guidance.\n");
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd));

		const changes = await catalog.indexAgentFile({
			path: agentPath,
			content: "See @docs/style.md\n",
			trust: "project",
		});

		expect(changes.filesAdded).toHaveLength(1);
		expect(changes.filesActivated).toHaveLength(1);
		expect(catalog.snapshot().files).toEqual([
			expect.objectContaining({
				path: docPath,
				body: "Use style guidance.",
				active: true,
				alwaysInclude: true,
				sourceAgentPaths: [agentPath],
			}),
		]);
	});

	it("expands glob mentions into mentioned guidance files", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "See @docs/**/*.md\n");
		const firstDocPath = await writeProjectFile(cwd, "docs/a.md", "A guidance.\n");
		const secondDocPath = await writeProjectFile(cwd, "docs/nested/b.md", "B guidance.\n");
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd));

		await catalog.indexAgentFile({
			path: agentPath,
			content: "See @docs/**/*.md\n",
			trust: "project",
		});

		expect(catalog.snapshot().files.map((file) => file.path)).toEqual([firstDocPath, secondDocPath]);
		expect(catalog.snapshot().files.every((file) => file.active)).toBe(true);
	});

	it("keeps guidance with frontmatter globs pending until an observed path matches", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "See @docs/typescript.md\n");
		const docPath = await writeProjectFile(
			cwd,
			"docs/typescript.md",
			"---\nglobs:\n  - '**/*.ts'\n---\nUse TypeScript guidance.\n",
		);
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd));

		const indexChanges = await catalog.indexAgentFile({
			path: agentPath,
			content: "See @docs/typescript.md\n",
			trust: "project",
		});
		const unmatchedChanges = catalog.observePath(path.join(cwd, "README.md"));
		const matchedChanges = catalog.observePath(path.join(cwd, "src", "amp-state.ts"));

		expect(indexChanges.filesAdded).toEqual([
			expect.objectContaining({
				path: docPath,
				active: false,
				alwaysInclude: false,
				globs: [expect.objectContaining({ matcherPattern: "**/*.ts" })],
			}),
		]);
		expect(unmatchedChanges.filesActivated).toEqual([]);
		expect(matchedChanges.filesActivated).toEqual([
			expect.objectContaining({
				path: docPath,
				active: true,
				activationReason: expect.stringContaining("**/*.ts"),
			}),
		]);
		expect(catalog.snapshot().files[0]).toEqual(
			expect.objectContaining({
				body: "Use TypeScript guidance.",
				active: true,
			}),
		);
	});

	it("resolves ./ frontmatter globs relative to the mentioned guidance file", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "See @docs/local.md\n");
		const docPath = await writeProjectFile(
			cwd,
			"docs/local.md",
			"---\nglobs:\n  - './local/**'\n---\nUse local docs guidance.\n",
		);
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd));

		await catalog.indexAgentFile({
			path: agentPath,
			content: "See @docs/local.md\n",
			trust: "project",
		});
		const unmatchedChanges = catalog.observePath(path.join(cwd, "src", "local", "example.ts"));
		const matchedChanges = catalog.observePath(path.join(cwd, "docs", "local", "example.ts"));

		expect(unmatchedChanges.filesActivated).toEqual([]);
		expect(matchedChanges.filesActivated).toEqual([
			expect.objectContaining({
				path: docPath,
				active: true,
				activationReason: expect.stringContaining("local/**"),
			}),
		]);
	});

	it("reports local-path diagnostics for project agent files and can block them", async () => {
		const cwd = await createTempProject();
		const allowedAgentPath = await writeProjectFile(cwd, "allowed/AGENTS.md", "");
		const blockedAgentPath = await writeProjectFile(cwd, "blocked/AGENTS.md", "");
		const localDocPath = await writeProjectFile(cwd, "local-doc.md", "Local guidance.\n");
		const allowedCatalog = createMentionedGuidanceCatalog(
			testOptions(cwd, { allowAbsoluteMentionsFromProjectFiles: true }),
		);
		const blockedCatalog = createMentionedGuidanceCatalog(
			testOptions(cwd, { allowAbsoluteMentionsFromProjectFiles: false }),
		);

		await allowedCatalog.indexAgentFile({
			path: allowedAgentPath,
			content: `See @${localDocPath}\n`,
			trust: "project",
		});
		await blockedCatalog.indexAgentFile({
			path: blockedAgentPath,
			content: `See @${localDocPath}\n`,
			trust: "project",
		});

		expect(allowedCatalog.snapshot().files).toEqual([
			expect.objectContaining({
				path: localDocPath,
				active: true,
			}),
		]);
		expect(allowedCatalog.snapshot().diagnostics).toEqual([expect.stringContaining("Security note:")]);
		expect(blockedCatalog.snapshot().files).toEqual([]);
		expect(blockedCatalog.snapshot().mentions).toEqual([
			expect.objectContaining({
				resolvedPaths: [],
			}),
		]);
		expect(blockedCatalog.snapshot().diagnostics).toEqual([expect.stringContaining("Blocked local mention")]);
	});

	it("blocks home-relative mentions from project agent files when local mentions are disabled", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "See @~/amp-mentioned-guidance-missing.md\n");
		const catalog = createMentionedGuidanceCatalog(
			testOptions(cwd, { allowAbsoluteMentionsFromProjectFiles: false }),
		);

		await catalog.indexAgentFile({
			path: agentPath,
			content: "See @~/amp-mentioned-guidance-missing.md\n",
			trust: "project",
		});

		expect(catalog.snapshot().files).toEqual([]);
		expect(catalog.snapshot().mentions).toEqual([
			expect.objectContaining({
				raw: "~/amp-mentioned-guidance-missing.md",
				resolvedPaths: [],
			}),
		]);
		expect(catalog.snapshot().diagnostics).toEqual([expect.stringContaining("Blocked local mention")]);
	});

	it("reports missing, unreadable, and oversized mentioned guidance diagnostics", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(
			cwd,
			"AGENTS.md",
			"See @docs/missing.md, @docs/directory.md, and @docs/large.md\n",
		);
		await mkdir(path.join(cwd, "docs", "directory.md"), { recursive: true });
		await writeProjectFile(cwd, "docs/large.md", "This content is too large for the configured limit.\n");
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd, { maxGuidanceFileBytes: 10 }));

		await catalog.indexAgentFile({
			path: agentPath,
			content: "See @docs/missing.md, @docs/directory.md, and @docs/large.md\n",
			trust: "project",
		});

		expect(catalog.snapshot().files).toEqual([]);
		expect(catalog.snapshot().diagnostics).toEqual(
			expect.arrayContaining([
				expect.stringContaining("Mentioned file does not exist or is unreadable"),
				expect.stringContaining("directory.md"),
				expect.stringContaining("exceeds maxGuidanceFileBytes"),
			]),
		);
	});

	it("caps glob mention expansion at maxMentionGlobMatches", async () => {
		const cwd = await createTempProject();
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", "See @docs/*.md\n");
		await writeProjectFile(cwd, "docs/a.md", "A\n");
		await writeProjectFile(cwd, "docs/b.md", "B\n");
		await writeProjectFile(cwd, "docs/c.md", "C\n");
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd, { maxMentionGlobMatches: 2 }));

		await catalog.indexAgentFile({
			path: agentPath,
			content: "See @docs/*.md\n",
			trust: "project",
		});

		expect(catalog.snapshot().files).toHaveLength(2);
		expect(catalog.snapshot().diagnostics).toEqual([expect.stringContaining("matched 3 files; using first 2")]);
	});

	it("ignores mentions inside code fences, email addresses, and package names", async () => {
		const cwd = await createTempProject();
		const agentContent = [
			"Before @docs/visible.md",
			"```",
			"@docs/hidden.md",
			"```",
			"Ignore person@example.com and @scope/pkg",
		].join("\n");
		const agentPath = await writeProjectFile(cwd, "AGENTS.md", agentContent);
		const visibleDocPath = await writeProjectFile(cwd, "docs/visible.md", "Visible guidance.\n");
		await writeProjectFile(cwd, "docs/hidden.md", "Hidden guidance.\n");
		const catalog = createMentionedGuidanceCatalog(testOptions(cwd));

		await catalog.indexAgentFile({
			path: agentPath,
			content: agentContent,
			trust: "project",
		});

		expect(catalog.snapshot().files).toEqual([
			expect.objectContaining({
				path: visibleDocPath,
			}),
		]);
		expect(catalog.snapshot().mentions.map((mention) => mention.raw)).toEqual(["docs/visible.md"]);
	});
});

async function createTempProject(): Promise<string> {
	const dir = await realpath(await mkdtemp(path.join(tmpdir(), "pi-amp-mentioned-guidance-")));
	tempDirs.push(dir);
	return dir;
}

async function writeProjectFile(cwd: string, relativePath: string, content: string): Promise<string> {
	const filePath = path.join(cwd, relativePath);
	await mkdir(path.dirname(filePath), { recursive: true });
	await writeFile(filePath, content, "utf-8");
	return realpath(filePath);
}

function testOptions(cwd: string, overrides: Partial<MentionedGuidanceOptions> = {}): MentionedGuidanceOptions {
	return {
		cwd,
		maxGuidanceFileBytes: overrides.maxGuidanceFileBytes ?? 65_536,
		maxMentionGlobMatches: overrides.maxMentionGlobMatches ?? 100,
		allowAbsoluteMentionsFromProjectFiles: overrides.allowAbsoluteMentionsFromProjectFiles ?? true,
		ignoredDirectories: overrides.ignoredDirectories ?? [".git", "node_modules", ".pi", "dist", "build"],
	};
}
