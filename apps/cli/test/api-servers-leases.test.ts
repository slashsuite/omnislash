// Which server each lease goes to when a servers file names a home and a team server: machine leases (cpu, port,
// flake) stay on home, a ticket lease follows its ticket, a repo lease follows the server listing that project.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { freshDbPath, runCli } from "./helpers.ts";
import { twoServers, type TwoServers } from "./support/two-servers.ts";

let s: TwoServers;

beforeEach(() => {
	s = twoServers();
	s.home.projects.push({ id: "personal", name: "personal", key: "OB" });
	s.team.projects.push({ id: "slashslash", name: "slashslash", key: "SS" });
});

afterEach(() => s.close());

const acquire = (resource: string, extra: string[] = []) =>
	runCli(freshDbPath(), ["lease", "acquire", resource, "--holder", "tester", ...extra], { cwd: s.dir });
const leaseWrites = (server: TwoServers["home"]) => server.writes().filter((w) => w.path === "/leases");

describe("lease routing", () => {
	for (const resource of ["cpu:browser", "port:4510", "flake:slot"]) {
		test(`${resource} goes to home`, async () => {
			s.configure();
			const res = await acquire(resource);
			expect(res.code).toBe(0);
			expect(leaseWrites(s.home)).toHaveLength(1);
			expect(s.team.seen).toHaveLength(0);
		});
	}

	test("a ticket lease goes to its project's server", async () => {
		s.team.items.set("SS-3", { id: "40", ref: "SS-3", title: "team item" });
		s.configure();
		const team = await acquire("ticket:SS-3");
		expect(team.code).toBe(0);
		expect(leaseWrites(s.team)).toHaveLength(1);
		expect(JSON.parse(leaseWrites(s.team)[0]!.body).resource).toBe("ticket:ss-3");

		s.home.items.set("OB-4", { id: "4", ref: "OB-4", title: "home item" });
		expect((await acquire("ticket:OB-4")).code).toBe(0);
		expect(leaseWrites(s.home)).toHaveLength(1);
		expect(leaseWrites(s.team)).toHaveLength(1);
	});

	test("repo:<id> goes to the server listing that project id", async () => {
		s.configure();
		expect((await acquire("repo:slashslash")).code).toBe(0);
		expect(leaseWrites(s.team)).toHaveLength(1);
		expect(leaseWrites(s.home)).toHaveLength(0);
		expect((await acquire("repo:personal")).code).toBe(0);
		expect(leaseWrites(s.home)).toHaveLength(1);
	});

	test("a worktree: lease needs --server when both servers are set", async () => {
		s.configure();
		const res = await acquire("worktree:/tmp/wt");
		expect(res.code).toBe(2);
		expect(res.err).toContain("--server");
		expect((await acquire("worktree:/tmp/wt", ["--server", "team"])).code).toBe(0);
		expect((await acquire("role-delivery:acme:architect")).code).toBe(res.code);
		expect(leaseWrites(s.team)).toHaveLength(1);
		expect(leaseWrites(s.home)).toHaveLength(0);
	});

	test("with team only, cpu:browser is refused and the message names the setup", async () => {
		const path = s.configure(["team"]);
		const res = await acquire("cpu:browser");
		expect(res.code).toBe(1);
		expect(res.err).toContain(path);
		expect(res.err).toContain("home");
		expect(s.team.seen).toHaveLength(0);
	});

	test("with team only, a ticket lease on a team ticket still goes to team", async () => {
		s.configure(["team"]);
		expect((await acquire("ticket:SS-3")).code).toBe(0);
		expect(leaseWrites(s.team)).toHaveLength(1);
	});
});
