










import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { OB_API_LOCAL_ONLY } from "../../../apps/cli/src/api/contract.ts";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { cliDocs } from "../../../apps/cli/test/support/cli-docs.ts";

/** gmail, cal, agenda and google are the bundled google command plugin: these tests turn it on through the shared fixture plugins file. */
const INTEGRATION_PLUGINS = join(import.meta.dir, "../../../apps/cli/test/fixtures/integration-plugins.json");

const prevPluginsFile = process.env.OB_PLUGINS_FILE;
beforeAll(() => {
	process.env.OB_PLUGINS_FILE = INTEGRATION_PLUGINS;
});
afterAll(() => {
	if (prevPluginsFile === undefined) delete process.env.OB_PLUGINS_FILE;
	else process.env.OB_PLUGINS_FILE = prevPluginsFile;
});

const README = cliDocs();

describe("the split, which was the bug (1319)", () => {
	test("the server's not-served list has no `google` row", () => {



		expect(OB_API_LOCAL_ONLY.google).toBeUndefined();
	});
});

describe("docs name which google subcommand is served (1319)", () => {
	test("HELP's google section marks auth-url as served", async () => {
		const google = await runCli(freshDbPath(), ["help", "google"]);
		expect(google.code).toBe(0);
		const googleHelp = google.out;
		const entry = googleHelp.match(/\n {2}auth-url[\s\S]*?(?=\n {2}\S|\n\n|$)/)?.[0] ?? "";
		expect(entry.length).toBeGreaterThan(0);
		expect(entry).toMatch(/served/i);
		expect(entry).not.toMatch(/not served/i);
		const sub = await runCli(freshDbPath(), ["help", "google", "auth-url"]);
		expect(sub.code).toBe(0);
		const subHelp = sub.out;
		expect(subHelp).toMatch(/served/i);
		expect(subHelp).not.toMatch(/not served/i);
	});

	test("the README says which google subcommand is served", () => {


		expect(README).toMatch(/`google auth-url`[\s\S]{0,120}?served/i);
	});
});
