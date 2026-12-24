import { intakeCommands } from "../src/request-ref.ts";
// How ob routes each command between a home and a team server named in servers.jsonc. Offline: both servers are
// real Bun servers bound to 127.0.0.1 (test/support/two-servers.ts).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chooseServer, homeApiClient, parseServersConfig, resolveApiMode, Servers } from "../src/api/servers.ts";
import type { Flags } from "../src/ctx.ts";
import { machineConfigIo } from "../src/model-routes-io.ts";
import { freshDbPath, runCli } from "./helpers.ts";
import { twoServers, type TwoServers } from "./support/two-servers.ts";

let s: TwoServers;

beforeEach(() => {
	s = twoServers();
	s.home.projects.push({ id: "personal", name: "personal", key: "OB" });
	s.team.projects.push({ id: "slashslash", name: "slashslash", key: "SS" });
});

afterEach(() => s.close());

const run = (argv: string[]) => runCli(freshDbPath(), argv, { cwd: s.dir });
const hit = (server: { seen: Array<{ method: string; path: string }> }, method: string, path: string) =>
	server.seen.some((r) => r.method === method && r.path === path);

describe("servers.jsonc", () => {
	test("parses both entries, resolving token files next to it", () => {
		const path = s.configure();
		const config = parseServersConfig(readFileSync(path, "utf8"), path);
		expect(config.home?.url).toBe(s.home.url);
		expect(config.team?.tokenFile).toBe(join(s.dir, "team.token"));
	});

	test("an unknown key is refused by name", () => {
		expect(() => parseServersConfig('{"home": {"url": "http://x", "token_file": "t", "tokn": 1}}', join(s.dir, "x.jsonc"))).toThrow(/tokn/);
		expect(() => parseServersConfig('{"work": {"url": "http://x", "token_file": "t"}}', join(s.dir, "x.jsonc"))).toThrow(/work/);
	});

	test("OMNISLASH_API beats the servers file", () => {
		s.configure();
		const prev = process.env.OMNISLASH_API;
		process.env.OMNISLASH_API = "http://127.0.0.1:1";
		try {
			expect(resolveApiMode()?.kind).toBe("single");
		} finally {
			if (prev === undefined) delete process.env.OMNISLASH_API;
			else process.env.OMNISLASH_API = prev;
		}
		expect(resolveApiMode()?.kind).toBe("servers");
	});

	test("home sends the machine-wide Access pair and team sends none; an access_file wins for its server", async () => {
		process.env.OMNISLASH_API_ACCESS_CLIENT_ID = "machine-id";
		process.env.OMNISLASH_API_ACCESS_CLIENT_SECRET = "machine-secret";
		writeFileSync(join(s.dir, "team-access.json"), JSON.stringify({ client_id: "team-id", client_secret: "team-secret" }));
		s.configure();
		const servers = new Servers(resolveApiModeConfig());
		await servers.client("home").projects();
		await servers.client("team").projects();
		expect(s.home.seen.at(-1)?.accessId).toBe("machine-id");
		expect(s.team.seen.at(-1)?.accessId).toBeNull();
		s.configure(["home", "team"], { team: { access_file: "team-access.json" } });
		await new Servers(resolveApiModeConfig()).client("team").projects();
		expect(s.team.seen.at(-1)?.accessId).toBe("team-id");
		expect(s.home.seen.at(-1)?.auth).toBe("Bearer home-token-value");
		expect(s.team.seen.at(-1)?.auth).toBe("Bearer team-token-value");
	});
});

function resolveApiModeConfig() {
	const mode = resolveApiMode();
	if (mode?.kind !== "servers") throw new Error("expected servers mode");
	return mode.config;
}

describe("by project", () => {
	test("ob add --project slashslash reaches team only, and --project personal home only", async () => {
		s.configure();
		const team = await run(["add", "a team task", "--project", "slashslash", "--json"]);
		expect(team.code).toBe(0);
		expect(hit(s.team, "POST", "/items")).toBe(true);
		expect(hit(s.home, "POST", "/items")).toBe(false);

		const home = await run(["add", "a home task", "--project", "personal", "--json"]);
		expect(home.code).toBe(0);
		expect(s.home.writes().filter((w) => w.path === "/items")).toHaveLength(1);
		expect(s.team.writes().filter((w) => w.path === "/items")).toHaveLength(1);
	});

	test("the project map is cached, so a second command asks no server for it", async () => {
		s.configure();
		await run(["add", "one", "--project", "slashslash"]);
		const before = s.home.seen.filter((r) => r.path === "/projects").length + s.team.seen.filter((r) => r.path === "/projects").length;
		expect(before).toBe(2);
		await run(["add", "two", "--project", "slashslash"]);
		const after = s.home.seen.filter((r) => r.path === "/projects").length + s.team.seen.filter((r) => r.path === "/projects").length;
		expect(after).toBe(2);
	});

	test("a project key listed by both servers is refused, naming both", async () => {
		s.team.projects.push({ id: "other", name: "other", key: "OB" });
		s.configure();
		const res = await run(["add", "x", "--project", "OB"]);
		expect(res.code).toBe(1);
		expect(res.err).toContain(s.home.url);
		expect(res.err).toContain(s.team.url);
		expect(s.home.writes()).toHaveLength(0);
		expect(s.team.writes()).toHaveLength(0);
	});
});

describe("by ref", () => {
	test("ob show with a team key reaches team", async () => {
		s.team.items.set("SS-3", { id: "40", ref: "SS-3", title: "team item" });
		s.configure();
		const res = await run(["show", "SS-3", "--json"]);
		expect(res.code).toBe(0);
		expect(res.out).toContain("team item");
		expect(hit(s.team, "GET", "/items/SS-3")).toBe(true);
		expect(s.home.seen.some((r) => r.path.startsWith("/items"))).toBe(false);
	});

	test("an alias home does not know is asked of team, and no write reaches home", async () => {
		s.team.items.set("OB-5", { id: "41", ref: "SS-4", title: "moved to team" });
		s.configure();
		const res = await run(["tag", "OB-5", "moved"]);
		expect(res.code).toBe(0);
		expect(hit(s.home, "GET", "/items/OB-5")).toBe(true);
		expect(hit(s.team, "GET", "/items/OB-5")).toBe(true);
		expect(s.home.writes()).toHaveLength(0);
		expect(s.team.writes().length).toBeGreaterThan(0);
	});

	test("a bare number found on both servers is refused, naming both", async () => {
		s.home.items.set("7", { id: "7", ref: "OB-7", title: "home seven" });
		s.team.items.set("7", { id: "7", ref: "SS-7", title: "team seven" });
		s.configure();
		const res = await run(["show", "7"]);
		expect(res.code).toBe(1);
		expect(res.err).toContain("OB-7");
		expect(res.err).toContain("SS-7");
	});

	test("a bare number found on team only is refused, printing the team ref", async () => {
		s.team.items.set("8", { id: "8", ref: "SS-8", title: "team eight" });
		s.configure();
		const res = await run(["show", "8"]);
		expect(res.code).toBe(1);
		expect(res.err).toContain("SS-8");
		expect(res.out).not.toContain("team eight");
	});

	test("a bare number found on home only reaches home", async () => {
		s.home.items.set("9", { id: "9", ref: "OB-9", title: "home nine" });
		s.configure();
		const res = await run(["show", "9", "--json"]);
		expect(res.code).toBe(0);
		expect(res.out).toContain("home nine");
	});
});

describe("no ticket to route by", () => {
	test("a ref with the no-project key is home's, asked of no other server", async () => {
		s.home.projects[0]!.key = "PE";
		s.home.items.set("OB-5", { id: "5", ref: "OB-5", title: "loose" });
		s.configure();
		s.team.stop();
		const res = await run(["show", "OB-5", "--json"]);
		expect(res.code).toBe(0);
		expect(hit(s.home, "GET", "/projects")).toBe(false);
	});

	test("spinoff land --id needs --server when both servers are set", async () => {
		s.configure();
		const res = await run(["spinoff", "land", "--id", "5", "--pr-url", ""]);
		expect(res.code).toBe(2);
		expect(res.err).toContain("--server");
		expect(s.home.writes()).toHaveLength(0);
		await run(["spinoff", "land", "--id", "5", "--pr-url", "", "--server", "team"]);
		expect(hit(s.team, "POST", "/spinoffs/land")).toBe(true);
		expect(s.home.writes()).toHaveLength(0);
	});
});

describe("home-only state", () => {
	test("night, secret, creds and memory use home, and the night lock is read from home", async () => {
		s.configure();
		await run(["night", "--json"]);
		expect((await run(["secret", "list", "--json"])).code).toBe(0);
		expect((await run(["creds", "--json"])).code).toBe(0);
		expect((await run(["memory", "add", "a fact", "--json"])).code).toBe(0);
		expect(hit(s.home, "GET", "/night")).toBe(true);
		expect(hit(s.home, "GET", "/secrets")).toBe(true);
		expect(hit(s.home, "GET", "/creds")).toBe(true);
		expect(hit(s.home, "POST", "/items")).toBe(true);
		expect(s.team.seen).toHaveLength(0);

		await run(["add", "x", "--project", "slashslash"]);
		expect(s.team.seen.some((r) => r.path === "/night")).toBe(false);
	});

	test("a guarded command on a team ref reads the night lock from home, and team's lock is never asked", async () => {
		s.team.items.set("SS-3", { id: "40", ref: "SS-3", title: "team item" });
		s.team.nightUntil = "2099-01-01T07:00:00Z";
		s.configure();
		expect((await run(["close", "SS-3"])).code).toBe(0);
		expect(hit(s.home, "GET", "/night")).toBe(true);
		expect(hit(s.team, "GET", "/night")).toBe(false);
		expect(hit(s.team, "POST", "/items/SS-3/close")).toBe(true);

		s.home.nightUntil = "2099-01-01T07:00:00Z";
		const writes = s.team.writes().length;
		const refused = await run(["close", "SS-3"]);
		expect(refused.code).toBe(1);
		expect(refused.err).toContain("off for the night");
		expect(s.team.writes()).toHaveLength(writes);
	});

	test("role tick runs on home and reads its night lock there; --server team is a usage error", async () => {
		s.home.nightUntil = "2099-01-01T07:00:00Z";
		s.configure();
		const res = await run(["role", "tick", "--json"]);
		expect(res.code).toBe(0);
		expect((JSON.parse(res.out) as { schedules: { night_locked: boolean } }).schedules.night_locked).toBe(true);
		expect(hit(s.home, "GET", "/night")).toBe(true);
		expect(s.team.seen).toHaveLength(0);

		const team = await run(["role", "tick", "--server", "team", "--json"]);
		expect(team.code).toBe(2);
		expect(team.err).toContain("ob role lives on the home server, so --server team does not apply");
		expect(s.team.seen).toHaveLength(0);
	});

	test("with team only, a guarded command skips the night lock", async () => {
		s.team.items.set("SS-3", { id: "40", ref: "SS-3", title: "team item" });
		s.team.nightUntil = "2099-01-01T07:00:00Z";
		s.configure(["team"]);
		expect((await run(["close", "SS-3"])).code).toBe(0);
		expect(hit(s.team, "GET", "/night")).toBe(false);
		expect(hit(s.team, "POST", "/items/SS-3/close")).toBe(true);
	});

	test("with team only: night, secret and creds are refused naming the setup, the night lock is skipped", async () => {
		const path = s.configure(["team"]);
		for (const argv of [["night"], ["secret", "list"], ["creds"]]) {
			const res = await run(argv);
			expect(res.code).toBe(1);
			expect(res.err).toContain(path);
		}
		expect(s.team.seen).toHaveLength(0);
		expect((await run(["add", "x", "--project", "slashslash"])).code).toBe(0);
		expect(s.team.seen.some((r) => r.path === "/night")).toBe(false);
	});

	test("with team only, ob memory add writes the local file and skips the learning item", async () => {
		s.configure(["team"]);
		const res = await run(["memory", "add", "a local fact"]);
		expect(res.code).toBe(0);
		expect(res.err).toContain("local file only");
		expect(readFileSync(process.env.OMNISLASH_MEMORY_PATH!, "utf8")).toContain("a local fact");
		expect(s.team.writes()).toHaveLength(0);
	});

	test("--server team on a home-only command is a usage error", async () => {
		s.configure();
		const res = await run(["secret", "list", "--server", "team"]);
		expect(res.code).toBe(2);
		expect(s.team.seen).toHaveLength(0);
	});
});

describe("agents, role, t3, send and inbox are home's", () => {
	const HOME_ONLY: string[][] = [["agents"], ["role", "tick"], ["t3", "tree"], ["send", "core/architect", "hello"], ["inbox"]];

	test("each goes to home with a team server configured, even with --project naming a team project", async () => {
		s.configure();
		const servers = new Servers(resolveApiModeConfig());
		for (const [command, ...args] of HOME_ONLY) {
			for (const flags of [{}, { project: "slashslash" }]) {
				const route = await chooseServer(servers, { command: command!, args, flags: flags as unknown as Flags, cwd: s.dir });
				expect(route.label, `ob ${[command, ...args].join(" ")} ${JSON.stringify(flags)}`).toBe("home");
			}
		}
	});

	test("ob agents reads home's registry and never asks team", async () => {
		s.configure();
		const res = await run(["agents", "--json"]);
		expect(res.code, res.err).toBe(0);
		expect(hit(s.home, "GET", "/agents")).toBe(true);
		expect(s.team.seen).toHaveLength(0);
	});

	test("--server team on each is a usage error that reaches neither server", async () => {
		s.configure();
		for (const argv of HOME_ONLY) {
			const res = await run([...argv, "--server", "team"]);
			expect(res.code, argv.join(" ")).toBe(2);
			expect(res.err).toContain(`ob ${argv[0]} lives on the home server`);
		}
		expect(s.team.seen).toHaveLength(0);
		expect(s.home.seen.filter((r) => r.path !== "/night")).toHaveLength(0);
	});

	test("with team only, each is refused naming the setup", async () => {
		const path = s.configure(["team"]);
		const servers = new Servers(resolveApiModeConfig());
		for (const [command, ...args] of HOME_ONLY) {
			await expect(chooseServer(servers, { command: command!, args, flags: {} as Flags, cwd: s.dir })).rejects.toThrow(path);
		}
	});
});

describe("list, search, triage", () => {
	const reads: Array<[string[], string]> = [
		[["list"], "/items"],
		[["search", "words"], "/search"],
		[["triage"], "/triage"],
	];

	test("default to home", async () => {
		s.configure();
		for (const [argv, path] of reads) {
			const res = await run([...argv, "--json"]);
			expect(res.code).toBe(0);
			expect(hit(s.home, "GET", path)).toBe(true);
		}
		expect(s.team.seen).toHaveLength(0);
	});

	test("honour --server team, which never reaches the query", async () => {
		s.configure();
		for (const [argv, path] of reads) {
			const res = await run([...argv, "--server", "team", "--json"]);
			expect(res.code).toBe(0);
			expect(hit(s.team, "GET", path)).toBe(true);
		}
		expect(s.home.seen.filter((r) => r.path !== "/night")).toHaveLength(0);
		expect(s.team.seen.some((r) => r.search.includes("server"))).toBe(false);
	});

	test("list --project follows the project's server", async () => {
		s.configure();
		expect((await run(["list", "--project", "slashslash", "--json"])).code).toBe(0);
		expect(hit(s.team, "GET", "/items")).toBe(true);
		expect(hit(s.home, "GET", "/items")).toBe(false);
	});

	test("an unknown --server value is a usage error", async () => {
		s.configure();
		expect((await run(["list", "--server", "work"])).code).toBe(2);
	});

	test("next reads both servers and says nothing on stderr", async () => {
		s.configure();
		const res = await run(["next"]);
		expect(res.code).toBe(0);
		expect(res.err).toBe("");
		expect(hit(s.home, "GET", "/next")).toBe(true);
		expect(hit(s.team, "GET", "/next")).toBe(true);
	});
});

describe("this machine's own config", () => {
	test("model routes and usage names read the home server", async () => {
		s.configure();
		const io = await machineConfigIo();
		await io.get("model_routes").catch(() => null);
		expect(s.home.seen.some((r) => r.path === "/config")).toBe(true);
		const client = homeApiClient();
		await client?.projects();
		expect(s.home.seen.some((r) => r.path === "/projects")).toBe(true);
		expect(s.team.seen).toHaveLength(0);
	});

	test("ob usage day reads thread names from home", async () => {
		s.configure();
		await run(["usage", "day", "--json"]);
		expect(s.team.seen).toHaveLength(0);
		expect(s.home.seen.some((r) => r.path === "/agents")).toBe(true);
	});

	test("an unreachable home server is an error, not a fall back to team", async () => {
		s.configure();
		s.home.stop();
		const res = await run(["list"]);
		expect(res.code).toBe(1);
		expect(s.team.seen).toHaveLength(0);
	});
});

test("Projects keys and request files use the default server without a repo lookup", async () => {
	s.configure();
	s.team.stop();
	const servers = new Servers(resolveApiModeConfig());
	for (const args of [["edit", "PRJ-1", "patch.json"], ["edit", "TEST-1/R2", "patch.json"], ["show", "PRJ-1"], ["create", "request.json"],
		...Object.keys(intakeCommands).map(verb => [verb, "PRJ-1"])]) {
		expect(await chooseServer(servers, { command: "project", args, flags: {} as Flags, cwd: s.dir })).toEqual({ label: "home" });
	}
	expect(hit(s.home, "GET", "/projects")).toBe(false);
});
