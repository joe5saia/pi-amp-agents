import path from "node:path";
import { describe, expect, it } from "vitest";
import { matchGuidanceGlobs, normalizeAmpGlob } from "../src/amp-globs.js";

describe("normalizeAmpGlob", () => {
	const cwd = path.resolve("/repo");
	const docDir = path.resolve("/repo/docs");

	it("implicitly prefixes bare globs with **/", () => {
		expect(normalizeAmpGlob("*.test.ts", docDir, cwd)).toMatchObject({
			baseDir: cwd,
			matcherPattern: "**/*.test.ts",
		});
	});

	it("resolves ./ globs relative to the mentioned file directory", () => {
		expect(normalizeAmpGlob("./local/**", docDir, cwd)).toMatchObject({
			baseDir: docDir,
			matcherPattern: "./local/**",
		});
	});

	it("matches observed files", () => {
		const glob = normalizeAmpGlob("*.tsx", docDir, cwd);
		expect(matchGuidanceGlobs([glob], path.resolve("/repo/packages/web/App.tsx"))?.glob.raw).toBe("*.tsx");
	});
});
