
import { expect, test } from "bun:test";
import { API_ROUTED_COMMANDS } from "../../../apps/cli/src/api/routing.ts";
import { SERVER_RULES } from "../../../apps/cli/src/api/servers.ts";

test("SERVER_RULES has a rule for exactly the API-routed commands", () => {
	expect(Object.keys(SERVER_RULES).sort()).toEqual([...API_ROUTED_COMMANDS].sort());
});
