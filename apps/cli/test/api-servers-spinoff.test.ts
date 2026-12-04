// `spinoff` with a home and a team server: a team ticket's queue, launch check and handoff go to team and leave home
// untouched, and `drain` and `reconcile` run their pass on each server in turn. Offline: both servers are real Bun
// servers on 127.0.0.1 (test/support/two-servers.ts), and the handoff's checkout is a git repo under the temp dir.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { __setT3Seam, type T3Seam } from "../src/t3/dispatch.ts";
import { fakeCleanRepoDir, freshDbPath, runCli } from "./helpers.ts";
import { ErrorAnswer, twoServers, type TwoServers } from "./support/two-servers.ts";
import { fillLanding, fillSpinoffs, refuseStamps, spinoffRow } from "./support/spinoff-fixture.ts";

let s: TwoServers;
let undoT3: () => void = () => {};
const savedThread = process.env.T3CODE_THREAD_ID;

beforeEach(() => {
	s = twoServers();
	s.home.projects.push({ id: "personal", name: "personal", key: "OB" });
	s.team.projects.push({ id: "slashslash", name: "slashslash", key: "SS" });
	s.home.items.set("OB-7", { id: "ob-7", ref: "OB-7", title: "a home ticket" });
	s.team.items.set("SS-7", { id: "ss-7", ref: "SS-7", title: "a team ticket" });
});

afterEach(() => {
	undoT3();
	undoT3 = () => {};
	if (savedThread === undefined) delete process.env.T3CODE_THREAD_ID;
	else process.env.T3CODE_THREAD_ID = savedThread;
	s.close();
});

const run = (argv: string[]) => runCli(freshDbPath(), argv, { cwd: s.dir });
const paths = (seen: Array<{ method: string; path: string }>) => seen.map((r) => `${r.method} ${r.path}`);
/** Everything a server was asked about spinoffs and leases: the reads a misrouted command would make. */
const spinoffTraffic = (server: TwoServers["home"]) => paths(server.seen).filter((p) => /\/(spinoffs|leases)/.test(p));
const DRAIN_WRITES = ["POST /spinoffs/reclaim", "POST /spinoffs/launchable", "POST /spinoffs/claim", "POST /spinoffs/stamp", "POST /spinoffs/launchable"];

/** What each command printed with one server, captured from the code before the loop existed. */
const ONE_SERVER: Record<string, { code: number; out: string; err: string }> = {
	"spinoff drain --all": { code: 0, out: "launched 0, failed 1 \u2014 2 still queued (1 build agents active)\n  no-checkout-here: launched 0, failed 1\n  ✗ OB-7: worktree create failed: fatal: cannot change to 'no-checkout-here': No such file or directory\n  ⏸ OB-8: left queued, ticket:OB-8 held by someone-else\n", err: "" },
	"spinoff drain --all --json": { code: 0, out: "{\n  \"launched\": [],\n  \"failed\": [\n    {\n      \"ticket\": \"OB-7\",\n      \"error\": \"worktree create failed: fatal: cannot change to 'no-checkout-here': No such file or directory\"\n    }\n  ],\n  \"blocked\": [\n    {\n      \"ticket\": \"OB-8\",\n      \"resource\": \"ticket:OB-8\",\n      \"holder\": \"someone-else\"\n    }\n  ],\n  \"not_ready\": [],\n  \"reclaimed\": [],\n  \"db_failures\": [],\n  \"remote_error\": null,\n  \"remaining_pending\": 2,\n  \"active\": 1,\n  \"scope\": \"all\",\n  \"skipped_other_repo\": [],\n  \"by_repo\": {\n    \"no-checkout-here\": {\n      \"launched\": 0,\n      \"failed\": 1\n    }\n  },\n  \"merged\": [],\n  \"reconcile_blocked\": []\n}\n", err: "" },
	"spinoff reconcile": { code: 0, out: "no building spinoffs landed yet\n", err: "" },
	"spinoff reconcile --json": { code: 0, out: "{\"merged\":[],\"blocked\":[],\"db_failures\":[],\"mirrored\":[],\"mirror_skipped\":[],\"retired\":[]}\n", err: "" },
};
const ONE_SERVER_LAND_REFUSED = "NOT RECORDED: OB-5 has landed (ticket done, or a landing commit on origin/main), but retiring the row on the server: the land was refused. Nothing was rolled back and nothing is queued. Recover with: ob spinoff land --id 5 --input-tokens 0 --output-tokens 0 --cache-creation-tokens 0 --cache-read-tokens 0 --total-tokens 0 --pr-url ''\n";
const ONE_SERVER_STAMP_REFUSED = "NOT RECORDED: OB-7 did NOT launch here (worktree create failed: fatal: cannot change to 'no-checkout-here': No such file or directory), but recording the failure on the server: the stamp was refused. Nothing was rolled back and nothing is queued. Recover with: ob spinoff reclaim (the claim lapses after 300s and the row is re-queued)\n";

describe("one server", () => {
	for (const how of ["servers file", "OMNISLASH_API"] as const) {
		test(`drain and reconcile print the same bytes as before (${how})`, async () => {
			for (const [argv, want] of Object.entries(ONE_SERVER)) {
				s.home.seen.length = 0;
				fillSpinoffs(s.home, "OB");
				const prev = process.env.OMNISLASH_API;
				if (how === "servers file") s.configure(["home"]);
				else {
					delete process.env.OB_SERVERS_FILE;
					process.env.OMNISLASH_API = s.home.url;
					process.env.OMNISLASH_API_TOKEN = "home-token-value";
				}
				try {
					const res = await run(argv.split(" "));
					expect({ code: res.code, out: res.out, err: res.err }).toEqual(want);
				} finally {
					if (prev === undefined) delete process.env.OMNISLASH_API;
					else process.env.OMNISLASH_API = prev;
				}
				if (argv.startsWith("spinoff drain")) expect(paths(s.home.writes())).toEqual(DRAIN_WRITES);
			}
		});
	}

	test("the land and reclaim recovery text names no server", async () => {
		s.configure(["home"]);
		fillLanding(s.home, "OB", true);
		const landed = await run(["spinoff", "reconcile"]);
		expect(landed.code).toBe(1);
		expect(landed.err).toBe(ONE_SERVER_LAND_REFUSED);
		s.home.routes.clear();
		fillSpinoffs(s.home, "OB");
		refuseStamps(s.home);
		const drained = await run(["spinoff", "drain", "--all"]);
		expect(drained.code).toBe(1);
		expect(drained.err).toBe(ONE_SERVER_STAMP_REFUSED);
	});
});

describe("a team ticket with both servers", () => {
	test("spinoff queue enqueues on team with the dispatcher thread, and home sees no spinoff traffic", async () => {
		s.configure();
		process.env.T3CODE_THREAD_ID = "thread-of-the-dispatcher";
		const repo = fakeCleanRepoDir("widgets");
		s.team.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: { widgets: repo } } }));
		s.team.routes.set("POST /spinoffs", (body) => ({ row: spinoffRow(11, String(body.ticket_ref), { repo: body.repo, branch: body.branch }), deduped: false }));
		const res = await run(["spinoff", "queue", "SS-7", "--repo", repo, "--branch", "fix-the-widget"]);
		expect(res.err).toBe("");
		expect(res.code).toBe(0);
		const enqueue = s.team.writes().filter((w) => w.path === "/spinoffs");
		expect(enqueue).toHaveLength(1);
		const body = JSON.parse(enqueue[0]!.body) as Record<string, unknown>;
		expect(body.ticket_ref).toBe("SS-7");
		expect(body.dispatcher_thread_id).toBe("thread-of-the-dispatcher");
		// dispatched_by is the server's own: the token's user, never a field the client sends.
		expect(body.dispatched_by).toBeUndefined();
		expect(s.home.writes()).toHaveLength(0);
		expect(spinoffTraffic(s.home)).toEqual([]);
	});

	test("spinoff <ref> reads the ticket: lease on team and is refused by team's hold, touching nothing on home", async () => {
		s.configure();
		const repo = fakeCleanRepoDir("widgets");
		undoT3 = __setT3Seam({ projects: async () => [{ id: "p1", title: "widgets", workspaceRoot: repo }] } as unknown as T3Seam);
		s.team.leases.push({ resource: "ticket:ss-7", holder: "another-session", expired: false, acquired_at: "2026-12-01T00:00:00Z", ttl_s: 600 });
		s.team.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: { widgets: repo } } }));
		const res = await run(["spinoff", "SS-7", "--repo", repo, "--branch", "fix-the-widget"]);
		expect(res.code).toBe(1);
		expect(res.err).toContain("not dispatched: ticket:ss-7");
		expect(res.err).toContain("another-session");
		expect(paths(s.team.seen)).toContain("GET /leases");
		expect(s.team.writes()).toHaveLength(0);
		expect(s.home.writes()).toHaveLength(0);
		expect(spinoffTraffic(s.home)).toEqual([]);
	});

	test("handoff stamps the team row on team and writes nothing to home", async () => {
		s.configure();
		const worktree = gitWorktree();
		const row = spinoffRow(21, "SS-7", { status: "launched", repo: worktree, worktree, branch: "fix-the-widget", base_sha: git(worktree, "rev-parse", "HEAD~1") });
		s.team.spinoffs.push(row);
		s.team.routes.set("POST /spinoffs/ready", (body) => ({ row: { ...row, id: body.id, status: "ready-for-gate" }, already: false, leasesReleased: true }));
		const res = await run(["spinoff", "handoff", "SS-7", "--no-note", "--ci-unchecked", "no network in the test"]);
		expect(res.err).toBe("");
		expect(res.code).toBe(0);
		const ready = s.team.writes().filter((w) => w.path === "/spinoffs/ready");
		expect(ready).toHaveLength(1);
		expect(JSON.parse(ready[0]!.body).id).toBe(21);
		expect(s.home.writes()).toHaveLength(0);
		expect(spinoffTraffic(s.home)).toEqual([]);
	});
});

describe("drain and reconcile with both servers", () => {
	beforeEach(() => {
		s.configure();
		fillSpinoffs(s.home, "OB");
		fillSpinoffs(s.team, "SS");
	});

	test("drain runs on home, then team, each claiming and stamping its own rows", async () => {
		const res = await run(["spinoff", "drain", "--all"]);
		expect(res.err).toBe("");
		expect(res.code).toBe(0);
		expect(paths(s.home.writes())).toEqual(DRAIN_WRITES);
		expect(paths(s.team.writes())).toEqual(DRAIN_WRITES);
		expect(s.home.writes().find((w) => w.path === "/spinoffs/claim")?.body).toContain('"id":7');
		const [home, team] = res.out.split("\n\n");
		expect(home!.split("\n")[0]).toBe("[home]");
		expect(home).toContain("✗ OB-7: ");
		expect(home).toContain("⏸ OB-8: left queued, ticket:OB-8 held by someone-else");
		expect(home).not.toContain("SS-");
		expect(team!.split("\n")[0]).toBe("[team]");
		expect(team).toContain("⏸ SS-8: left queued, ticket:SS-8 held by someone-else");
		expect(team).not.toContain("OB-");
		// Home's pass ends before team's starts.
		expect(s.home.seen.at(-1)!.at).toBeLessThan(s.team.seen.find((r) => r.path === "/spinoffs/config")!.at);
	});

	test("drain --json is one object per server", async () => {
		const res = await run(["spinoff", "drain", "--all", "--json"]);
		expect(res.code).toBe(0);
		const body = JSON.parse(res.out) as { servers: Array<Record<string, unknown>> };
		expect(body.servers.map((b) => b.server)).toEqual(["home", "team"]);
		expect((body.servers[1]!.blocked as Array<{ ticket: string }>)[0]!.ticket).toBe("SS-8");
		expect(body.servers[0]!.remaining_pending).toBe(2);
	});

	test("drain --server team runs team alone in the one-server shape", async () => {
		const res = await run(["spinoff", "drain", "--all", "--server", "team"]);
		expect(res.code).toBe(0);
		expect(res.out).toBe(ONE_SERVER["spinoff drain --all"]!.out.replaceAll("OB-", "SS-"));
		expect(s.home.writes()).toHaveLength(0);
		expect(spinoffTraffic(s.home)).toEqual([]);
	});

	test("team stopped: home's pass prints, team is named on stderr, exit 1", async () => {
		s.team.stop();
		const res = await run(["spinoff", "drain", "--all"]);
		expect(res.code).toBe(1);
		expect(res.out.split("\n")[0]).toBe("[home]");
		expect(res.out).not.toContain("[team]");
		expect(paths(s.home.writes())).toEqual(DRAIN_WRITES);
		expect(res.err).toStartWith(`error: the team (${s.team.url}) server failed: `);
		expect(res.err).toEndWith("; drained home only\n");
		expect(res.err.trim().split("\n")).toHaveLength(1);
	});

	test("home stopped: team's pass prints, home is named on stderr, exit 1", async () => {
		s.home.stop();
		const res = await run(["spinoff", "drain", "--all"]);
		expect(res.code).toBe(1);
		expect(res.out.split("\n")[0]).toBe("[team]");
		expect(paths(s.team.writes())).toEqual(DRAIN_WRITES);
		// Home also holds the night lock, so its read warns first; that warning is the lock's, not the drain's.
		const errors = res.err.trim().split("\n").filter((l) => !l.startsWith("warning: could not read the good-night lock"));
		expect(errors).toHaveLength(1);
		expect(errors[0]).toStartWith(`error: the home (${s.home.url}) server failed: `);
		expect(errors[0]).toEndWith("; drained team only");
	});

	test("both stopped: one error naming both", async () => {
		s.home.stop();
		s.team.stop();
		const res = await run(["spinoff", "drain", "--all"]);
		expect(res.code).toBe(1);
		expect(res.out).toBe("");
		expect(res.err).toContain(`the home (${s.home.url}) server failed`);
		expect(res.err).toContain(`the team (${s.team.url}) server failed`);
		expect(res.err.trim().split("\n").filter((l) => l.startsWith("error:"))).toHaveLength(1);
	});

	test("--repo mapped by home alone drains home, skips team with a note and exits 0", async () => {
		const repo = fakeCleanRepoDir("widgets");
		s.home.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: { widgets: repo } } }));
		const res = await run(["spinoff", "drain", "--repo", "widgets"]);
		expect(res.code).toBe(0);
		expect(res.out.split("\n")[0]).toBe("[home]");
		expect(res.out).not.toContain("[team]");
		expect(res.err).toBe(`note: skipped the team (${s.team.url}) server: it maps no repo 'widgets'\n`);
		// Team's pass stops at its config, before it reconciles, claims or launches.
		expect(s.team.writes()).toHaveLength(0);
		expect(spinoffTraffic(s.team)).toEqual(["GET /spinoffs/config"]);
		const json = await run(["spinoff", "drain", "--repo", "widgets", "--json"]);
		expect(json.code).toBe(0);
		expect((JSON.parse(json.out) as { servers: Array<{ server: string }> }).servers.map((p) => p.server)).toEqual(["home"]);
	});

	test("--repo mapped by team alone drains team and skips home", async () => {
		const repo = fakeCleanRepoDir("widgets");
		s.team.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: { widgets: repo } } }));
		const res = await run(["spinoff", "drain", "--repo", "widgets"]);
		expect(res.code).toBe(0);
		expect(res.out.split("\n")[0]).toBe("[team]");
		expect(res.err).toBe(`note: skipped the home (${s.home.url}) server: it maps no repo 'widgets'\n`);
		expect(s.home.writes()).toHaveLength(0);
	});

	test("--repo neither server maps is a usage error, exit 2, and nothing is written", async () => {
		const res = await run(["spinoff", "drain", "--repo", "widgets"]);
		expect(res.code).toBe(2);
		expect(res.out).toBe("");
		expect(res.err).toContain("error: spinoff drain launched nothing: neither server maps repo 'widgets'");
		expect(res.err).not.toContain("server failed");
		expect(s.home.writes()).toHaveLength(0);
		expect(s.team.writes()).toHaveLength(0);
	});

	test("a usage error in a looped pass keeps exit 2 and its own wording", async () => {
		const res = await run(["spinoff", "drain", "--all", "--repo", "widgets"]);
		expect(res.code).toBe(2);
		expect(res.err).toBe("error: spinoff drain takes --all or --repo <slug|path>, not both\n");
		expect(s.home.writes()).toHaveLength(0);
		expect(s.team.writes()).toHaveLength(0);
	});

	test("a skipped server leaves the other's report and NOT RECORDED lines", async () => {
		const repo = fakeCleanRepoDir("widgets");
		s.home.routes.set("GET /spinoffs/config", () => ({ config: { repo_checkouts: { widgets: repo } } }));
		fillLanding(s.home, "OB", true);
		const res = await run(["spinoff", "drain", "--repo", "widgets"]);
		expect(res.code).toBe(1);
		expect(res.out.split("\n")[0]).toBe("[home]");
		expect(res.err).toContain("NOT RECORDED: OB-5 has landed");
		expect(res.err).toContain(`note: skipped the team (${s.team.url}) server: it maps no repo 'widgets'`);
		expect(res.err).not.toContain("server failed");
	});

	test("a pass the API stops part way still prints what it did, and the stop is named with its server", async () => {
		fillLanding(s.team, "SS");
		s.team.routes.set("POST /spinoffs/launchable", () => new ErrorAnswer(503, "unavailable", "the team server is restarting"));
		const res = await run(["spinoff", "drain", "--all"]);
		expect(res.code).toBe(1);
		const [, team] = res.out.split("\n\n");
		expect(team!.split("\n")[0]).toBe("[team]");
		expect(team).toContain("SS-5");
		expect(res.err).toContain("the drain on team stopped: ");
		expect(res.err).not.toContain("server failed");
	});

	test("reconcile runs on each server and lands each server's row there", async () => {
		fillLanding(s.home, "OB");
		fillLanding(s.team, "SS");
		const res = await run(["spinoff", "reconcile"]);
		expect(res.err).toBe("");
		expect(res.code).toBe(0);
		expect(res.out).toBe("[home]\nmarked landed: OB-5\n\n[team]\nmarked landed: SS-5\n");
		expect(paths(s.home.writes())).toEqual(["POST /spinoffs/land"]);
		expect(paths(s.team.writes())).toEqual(["POST /spinoffs/land"]);
		const json = JSON.parse((await run(["spinoff", "reconcile", "--json"])).out) as { servers: Array<{ server: string; merged: string[] }> };
		expect(json.servers).toEqual([
			expect.objectContaining({ server: "home", merged: ["OB-5"] }),
			expect.objectContaining({ server: "team", merged: ["SS-5"] }),
		]);
	});

	test("reconcile with one server stopped names it and exits 1; both stopped is one error", async () => {
		fillLanding(s.home, "OB");
		s.team.stop();
		const res = await run(["spinoff", "reconcile"]);
		expect(res.code).toBe(1);
		expect(res.out).toBe("[home]\nmarked landed: OB-5\n");
		expect(res.err).toStartWith(`error: the team (${s.team.url}) server failed: `);
		expect(res.err).toEndWith("; reconciled home only\n");
		s.home.stop();
		const both = await run(["spinoff", "reconcile"]);
		expect(both.code).toBe(1);
		expect(both.err).toContain("the home (");
		expect(both.err).toContain("the team (");
	});

	test("recovery text names the server: land on team, reclaim on team", async () => {
		fillLanding(s.team, "SS", true);
		const rec = await run(["spinoff", "reconcile"]);
		expect(rec.code).toBe(1);
		expect(rec.err).toContain("Recover with: ob spinoff land --id 5 --input-tokens 0 --output-tokens 0 --cache-creation-tokens 0 --cache-read-tokens 0 --total-tokens 0 --pr-url '' --server team\n");
		refuseStamps(s.team);
		const drained = await run(["spinoff", "drain", "--all"]);
		expect(drained.err).toContain("Recover with: ob spinoff reclaim --server team (the claim lapses");
		expect(drained.err).not.toContain("--server home");
	});
});

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } }).trim();
}

/** A clean checkout on branch `fix-the-widget`, one commit past main, under the temp dir. */
function gitWorktree(): string {
	// The ob repo's own name: a clean repo's handoff would also read the PR with gh, which needs a remote.
	const dir = join(s.dir, "omnislash");
	mkdirSync(dir);
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "README.md"), "widgets\n");
	git(dir, "add", "README.md");
	git(dir, "commit", "-q", "-m", "chore(core): start");
	git(dir, "checkout", "-q", "-b", "fix-the-widget");
	writeFileSync(join(dir, "widget.txt"), "fixed\n");
	git(dir, "add", "widget.txt");
	git(dir, "commit", "-q", "-m", "fix(core): the widget turns");
	return dir;
}
