import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderSubcommandHelp } from "../../../apps/cli/src/cli.ts";
import { installFakeT3 } from "../../../apps/cli/test/fake-t3.ts";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { cliDocs } from "../../../apps/cli/test/support/cli-docs.ts";













const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const README = cliDocs();
const COORD_SRC = readFileSync(join(import.meta.dir, "..", "src/commands/coord.ts"), "utf8");
const API_AGENT_SRC = readFileSync(join(import.meta.dir, "..", "..", "..", "apps/cli/src/api/client-handlers.ts"), "utf8");

describe("ob agent register ≠ launch (417)", () => {
  test("register under an architect hold launches nothing", async () => {

    const t3 = installFakeT3([REPO_ROOT]);
    try {
      const dbPath = freshDbPath();
      expect(
        (await runCli(dbPath, ["lease", "acquire", "ticket:417", "--holder", "architect-acme", "--ttl", "1800"])).code,
      ).toBe(0);

      const reg = await runCli(dbPath, [
        "agent",
        "register",
        "--id",
        "417",
        "--ticket",
        "417",
        "--holder",
        "architect-acme",
        "--launcher",
        "t3",
        "--status",
        "working",
      ]);
      expect(reg.code).toBe(0);
      expect(reg.out).toContain("registered 417");
      expect(t3.launches).toEqual([]);
    } finally {
      t3.restore();
    }
  });

  test("register handlers never reach for a launcher", () => {
    expect(COORD_SRC).not.toContain("headlessLauncher");
    expect(COORD_SRC).not.toContain("agentSpawn");
    const start = API_AGENT_SRC.indexOf("async function apiAgent");
    expect(start).toBeGreaterThan(-1);
    const next = API_AGENT_SRC.indexOf("\nasync function ", start + 1);
    const body = next === -1 ? API_AGENT_SRC.slice(start) : API_AGENT_SRC.slice(start, next);
    expect(body).not.toContain("launchRowIn");
    expect(body).not.toContain("headlessLauncher");
  });

  test("HELP and README say register ≠ launch", () => {
    expect(renderSubcommandHelp("agent", "register")).toContain("Register ≠ launch");
    expect(README).toContain("Register ≠ launch");
  });
});

