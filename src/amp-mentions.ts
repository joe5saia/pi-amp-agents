import { homedir } from "node:os";
import path from "node:path";

export interface RawMention {
	readonly token: string;
	readonly line: number;
	readonly column: number;
}

const mentionPattern = /(^|[\s([{<])@((?:~\/|\/|\.\.?\/|[A-Za-z0-9._-]+\/)[^\s)\]}>,;:'"]+)/g;
const trailingPunctuation = /[.!?]+$/;

export function parseMentions(markdown: string): RawMention[] {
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

export function resolveMentionToken(token: string, sourcePath: string): string {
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

export function containsGlobMagic(token: string): boolean {
	return /[*?{[!]/.test(token);
}
