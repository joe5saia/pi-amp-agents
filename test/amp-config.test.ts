import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAmpAgentsConfig } from "../src/amp-config.js";

const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("loadAmpAgentsConfig", () => {
	it("uses default config when the config file is missing", async () => {
		const cwd = await createTempProject();

		await expect(loadAmpAgentsConfig(cwd)).resolves.toMatchObject({
			mode: "augment-pi",
			stopAtHome: true,
			triggerTools: ["read", "edit", "write", "grep"],
		});
	});

	it("loads values from a valid config file", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(
			cwd,
			".pi/amp-agents.json",
			JSON.stringify({
				mode: "amp-strict",
				stopAtHome: false,
				triggerTools: ["find", "ls"],
			}),
		);

		await expect(loadAmpAgentsConfig(cwd)).resolves.toMatchObject({
			mode: "amp-strict",
			stopAtHome: false,
			triggerTools: ["find", "ls"],
		});
	});

	it("throws when the config file contains invalid JSON", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, ".pi/amp-agents.json", "{");

		await expect(loadAmpAgentsConfig(cwd)).rejects.toThrow("Failed to parse Amp agents config");
	});

	it("throws when the config file is not a JSON object", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, ".pi/amp-agents.json", "null");

		await expect(loadAmpAgentsConfig(cwd)).rejects.toThrow("must be a JSON object");
	});

	it("throws when a config field has the wrong type", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, ".pi/amp-agents.json", JSON.stringify({ stopAtHome: "true" }));

		await expect(loadAmpAgentsConfig(cwd)).rejects.toThrow('field "stopAtHome" must be a boolean');
	});

	it("throws when triggerTools contains an unsupported tool", async () => {
		const cwd = await createTempProject();
		await writeProjectFile(cwd, ".pi/amp-agents.json", JSON.stringify({ triggerTools: ["read", "unknown"] }));

		await expect(loadAmpAgentsConfig(cwd)).rejects.toThrow('field "triggerTools" must be an array');
	});
});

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
