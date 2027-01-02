


import { describe, expect, test } from "bun:test";
import { POSTGRES_SERVABLE_COMMANDS } from "../../../apps/cli/src/db/servable.ts";
import { jobForInvocation } from "../../../apps/cli/src/jobs.ts";

describe("OB-2286: ci and github are servable on Postgres", () => {
	test("both commands are on the servable list", () => {
		expect(POSTGRES_SERVABLE_COMMANDS.has("ci")).toBe(true);
		expect(POSTGRES_SERVABLE_COMMANDS.has("github")).toBe(true);
	});

	test("`ob ci main --notify` maps to the ci-main job the hourly unit records", () => {
		expect(jobForInvocation("ci", ["main"], { notify: true })).toBe("ci-main");
	});
});
