import { describe, expect, it } from "vitest";
import { parseMentions } from "../src/amp-mentions.js";

describe("parseMentions", () => {
	it("extracts path and glob mentions", () => {
		expect(parseMentions("See @docs/style.md and @specs/**/*.md.").map((mention) => mention.token)).toEqual([
			"docs/style.md",
			"specs/**/*.md",
		]);
	});

	it("ignores mentions inside fenced code blocks", () => {
		const markdown = "Before @docs/style.md\n```\n@docs/ignored.md\n```\nAfter @docs/after.md";
		expect(parseMentions(markdown).map((mention) => mention.token)).toEqual(["docs/style.md", "docs/after.md"]);
	});

	it("extracts home-relative and absolute mentions", () => {
		expect(parseMentions("Use @~/foo.md and @/tmp/bar.md").map((mention) => mention.token)).toEqual([
			"~/foo.md",
			"/tmp/bar.md",
		]);
	});

	it("does not parse emails or package names", () => {
		expect(parseMentions("mail a@b.com or install @scope/pkg")).toHaveLength(0);
	});
});
