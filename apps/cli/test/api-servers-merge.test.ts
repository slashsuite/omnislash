// `next`, `status` and `inflight` with a home and a team server: both are read at once and shown together, each row
// named by its server. Offline: both servers are real Bun servers on 127.0.0.1 (test/support/two-servers.ts), and the
// deadline test answers from memory.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chooseServer, parseServersConfig, Servers } from "../src/api/servers.ts";
import { mergedClientLimits, readBoth } from "../src/api/merged-reads.ts";
import { ApiError, type ApiRequest } from "../src/api/client.ts";
import { AppError } from "../src/errors.ts";
import type { Flags } from "../src/ctx.ts";
import { nightLine } from "../src/night.ts";
import { __setT3Seam, type T3Seam } from "../src/t3/dispatch.ts";
import { freshDbPath, runCli } from "./helpers.ts";
import { twoServers, type TwoServers } from "./support/two-servers.ts";
import { fillBoth } from "./support/merge-fixture.ts";

const UNTIL = "2099-12-02T05:00:00Z";
const NIGHT = nightLine({ until: UNTIL });
// A T3 with no projects: the thread block is read and is empty, whatever this machine runs.
const noT3 = { projects: async () => [], list: async () => ({ projectId: "", threads: [], nextCursor: null }) } as unknown as T3Seam;

let s: TwoServers;
let undoT3: () => void = () => {};

beforeEach(() => {
	s = twoServers();
	fillBoth(s);
	undoT3 = __setT3Seam(noT3);
});

afterEach(() => {
	undoT3();
	s.close();
});

const run = (argv: string[]) => runCli(freshDbPath(), argv, { cwd: s.dir });
const hit = (server: { seen: Array<{ method: string; path: string }> }, method: string, path: string) =>
	server.seen.some((r) => r.method === method && r.path === path);
const config = () => parseServersConfig(readFileSync(s.configure(), "utf8"), s.configure());
const route = (servers: Servers, command: string, flags: Record<string, string> = {}) =>
	chooseServer(servers, { command, args: [], flags: flags as unknown as Flags, cwd: s.dir });

/** What each command printed with one server, captured from the code before merged reads existed. */
const ONE_SERVER: Record<string, string> = {
	"next": `${NIGHT}
Triage inbox: 2 item(s) awaiting triage - run \`ob triage\`
OB-1	high  	open       	home first  ·personal
OB-22	medium	open       	home second  ·personal
`,
	"next --json": `[
  {
    "id": "OB-1",
    "ref": "OB-1",
    "type": "task",
    "title": "home first",
    "status": "open",
    "priority": null,
    "effective_priority": "high",
    "today_rank": null,
    "queue_rank": null,
    "project": "personal",
    "kind": null,
    "block_reason": null,
    "block_owner": null,
    "created_at": "2026-12-01T00:00:00Z",
    "updated_at": "2026-12-01T00:00:00Z",
    "closed_at": null
  },
  {
    "id": "OB-22",
    "ref": "OB-22",
    "type": "task",
    "title": "home second",
    "status": "open",
    "priority": null,
    "effective_priority": "medium",
    "today_rank": null,
    "queue_rank": null,
    "project": "personal",
    "kind": null,
    "block_reason": null,
    "block_owner": null,
    "created_at": "2026-12-01T00:00:00Z",
    "updated_at": "2026-12-01T00:00:00Z",
    "closed_at": null
  }
]
`,
	"next --table": `${NIGHT}
Triage inbox: 2 item(s) awaiting triage - run \`ob triage\`
ID     PRIO    STATUS  TITLE        PROJECT 
OB-1   high    open    home first   personal
OB-22  medium  open    home second  personal
`,
	"next -q": `OB-1
OB-22
`,
	"status": `${NIGHT}
Status \u2014 what's happening now

Agents
  (none)

Threads
  (none)

In-flight PRs
  (none)

Blocked
  (none)

Today's focus
  (none)

Recent journal (24h)
  (none)
`,
	"status --json": `{
  "agents": [],
  "needs_review": [],
  "in_flight_prs": {
    "addressing-comments": [],
    "waiting-review": [],
    "authoring": []
  },
  "blocked": [],
  "live_deploy": null,
  "night_lock": {
    "until": "2099-12-02T05:00:00Z"
  },
  "focus": [],
  "frontier": [],
  "frontier_note": null,
  "threads": {
    "threads": [],
    "needs_you": [],
    "unreadable": [],
    "truncated": 0,
    "error": null,
    "rows_error": null
  },
  "journal": [],
  "completed_spinoffs": []
}
`,
	"inflight": `builders (1)
  OB-1	building	OB	alice	th-home	-	row 1
leases (1)
  ticket:OB-1	ob-1	OB	alice	th-home	-
`,
	"inflight --json": `{
  "rows": [
    {
      "id": 1,
      "ticket": "OB-1",
      "status": "building",
      "branch": "ob-1",
      "builder": "ob-1",
      "project": "OB",
      "user": "alice",
      "thread": "th-home",
      "age_s": null
    }
  ],
  "leases": [
    {
      "resource": "ticket:OB-1",
      "class": "ticket",
      "holder": "ob-1",
      "project": "OB",
      "user": "alice",
      "thread": "th-home",
      "age_s": null
    }
  ]
}
`,
	"inflight -q": `OB-1
ticket:OB-1
`,
};

describe("routing", () => {
	test("merge picks both servers only when both are configured and nothing names one", async () => {
		const both = new Servers(config());
		for (const command of ["next", "status", "inflight"]) expect(await route(both, command)).toEqual({ label: "home", merged: true });
		expect(await route(both, "next", { server: "team" })).toEqual({ label: "team" });
		expect(await route(both, "next", { server: "home" })).toEqual({ label: "home" });
		expect((await route(both, "next", { project: "slashslash" })).merged).toBeUndefined();
		expect((await route(both, "next", { repo: "slashslash" })).merged).toBeUndefined();
		s.configure(["home"]);
		const one = new Servers(parseServersConfig(readFileSync(process.env.OB_SERVERS_FILE!, "utf8"), process.env.OB_SERVERS_FILE!));
		expect(await route(one, "next")).toEqual({ label: "home" });
	});

	test("one server in the file, or OMNISLASH_API, prints the same bytes as before", async () => {
		s.home.nightUntil = UNTIL;
		s.configure(["home"]);
		for (const [argv, out] of Object.entries(ONE_SERVER)) {
			const res = await run(argv.split(" "));
			expect({ argv, code: res.code, out: res.out, err: res.err }).toEqual({ argv, code: 0, out: `${out}`, err: "" });
		}
		process.env.OMNISLASH_API = s.home.url;
		process.env.OMNISLASH_API_TOKEN = "env-token";
		try {
			for (const [argv, out] of Object.entries(ONE_SERVER)) {
				const res = await run(argv.split(" "));
				expect({ argv, code: res.code, out: res.out, err: res.err }).toEqual({ argv, code: 0, out: `${out}`, err: "" });
			}
		} finally {
			delete process.env.OMNISLASH_API;
		}
		expect(s.team.seen).toHaveLength(0);
	});

	test("--server team, --server home and --project ask one server and print no labels", async () => {
		s.configure();
		const team = await run(["next", "--server", "team"]);
		expect(team.out).toBe("Triage inbox: 5 item(s) awaiting triage - run `ob triage`\nSS-3\thigh  \topen       \tteam first  ·slashslash\nSS-4\tlow   \topen       \ta longer team title  ·slashslash\n");
		expect(hit(s.home, "GET", "/next")).toBe(false);
		const home = await run(["inflight", "--server", "home", "-q"]);
		expect(home.out).toBe("OB-1\nticket:OB-1\n");
		expect(hit(s.team, "GET", "/spinoffs")).toBe(false);
		s.team.seen.length = 0;
		const byProject = await run(["next", "--project", "personal", "--json"]);
		expect((JSON.parse(byProject.out) as Array<Record<string, unknown>>).every((v) => !("server" in v))).toBe(true);
		expect(hit(s.team, "GET", "/next")).toBe(false);
		for (const res of [team, home, byProject]) expect({ code: res.code, err: res.err }).toEqual({ code: 0, err: "" });
	});
});

describe("next", () => {
	test("human: a home or team column first, home's rows first, each server's order kept", async () => {
		s.configure();
		const res = await run(["next"]);
		expect(res.code).toBe(0);
		expect(res.err).toBe("");
		expect(res.out).toBe(
			[
				"Triage inbox: 2 item(s) awaiting triage - run `ob triage`",
				"home\tOB-1\thigh  \topen       \thome first  ·personal",
				"home\tOB-22\tmedium\topen       \thome second  ·personal",
				"team\tSS-3\thigh  \topen       \tteam first  ·slashslash",
				"team\tSS-4\tlow   \topen       \ta longer team title  ·slashslash",
				"",
			].join("\n"),
		);
	});

	test("--json is one array with server added last to each item; [] when both are empty", async () => {
		s.configure();
		const res = await run(["next", "--json"]);
		const views = JSON.parse(res.out) as Array<Record<string, unknown>>;
		expect(views.map((v) => [v.ref, v.server])).toEqual([["OB-1", "home"], ["OB-22", "home"], ["SS-3", "team"], ["SS-4", "team"]]);
		expect(Object.keys(views[0]!).at(-1)).toBe("server");
		s.home.next = { items: [], triage_count: 0 };
		s.team.next = { items: [], triage_count: 0 };
		const empty = await run(["next", "--json"]);
		expect({ code: empty.code, out: empty.out }).toEqual({ code: 0, out: "[]\n" });
	});

	test("--table has a SERVER column first, widths over both servers' rows", async () => {
		s.configure();
		const res = await run(["next", "--table"]);
		expect(res.out.split("\n").slice(1)).toEqual([
			"SERVER  ID     PRIO    STATUS  TITLE                PROJECT   ",
			"home    OB-1   high    open    home first           personal  ",
			"home    OB-22  medium  open    home second          personal  ",
			"team    SS-3   high    open    team first           slashslash",
			"team    SS-4   low     open    a longer team title  slashslash",
			"",
		]);
	});

	test("quiet prints the refs alone, home's then team's", async () => {
		s.configure();
		expect((await run(["next", "-q"])).out).toBe("OB-1\nOB-22\nSS-3\nSS-4\n");
	});

	test("the night line prints once, from home; the triage banner counts home's inbox only", async () => {
		s.home.nightUntil = UNTIL;
		s.configure();
		const res = await run(["next"]);
		const lines = res.out.split("\n");
		expect(lines.slice(0, 2)).toEqual([NIGHT, "Triage inbox: 2 item(s) awaiting triage - run `ob triage`"]);
		expect(lines.filter((l) => l === NIGHT)).toHaveLength(1);
		expect(hit(s.team, "GET", "/night")).toBe(false);
	});
});

describe("status", () => {
	test("human: home's night line, then each server's report under its label", async () => {
		s.home.nightUntil = UNTIL;
		s.configure();
		const res = await run(["status"]);
		expect({ code: res.code, err: res.err }).toEqual({ code: 0, err: "" });
		const [homeBlock, teamBlock] = res.out.split("\n\n[team]\n\n");
		expect(homeBlock!.startsWith(`${NIGHT}\n[home]\n\nStatus`)).toBe(true);
		expect(teamBlock!.startsWith("Status")).toBe(true);
		expect(res.out.split("\n").filter((l) => l === NIGHT)).toHaveLength(1);
		// T3 threads are home's alone.
		expect(homeBlock).toContain("\nThreads\n");
		expect(teamBlock).not.toContain("Threads");
	});

	test("--json: the night lock once, then one body per server with server first and no night_lock", async () => {
		s.home.nightUntil = UNTIL;
		s.configure();
		const res = await run(["status", "--json"]);
		const body = JSON.parse(res.out) as { night_lock: unknown; servers: Array<Record<string, unknown>> };
		expect(Object.keys(body)).toEqual(["night_lock", "servers"]);
		expect(body.night_lock).toEqual({ until: UNTIL });
		expect(body.servers.map((b) => b.server)).toEqual(["home", "team"]);
		for (const b of body.servers) {
			expect(Object.keys(b)[0]).toBe("server");
			expect("night_lock" in b).toBe(false);
		}
		expect(body.servers[0]!.threads).not.toBeNull();
		expect(body.servers[1]!.threads).toBeNull();
	});

	test("a lock on team alone prints no night line, and team is never asked for one", async () => {
		s.team.nightUntil = UNTIL;
		s.configure();
		for (const argv of [["status"], ["next"], ["inflight"]]) expect((await run(argv)).out).not.toContain("Good night");
		const json = JSON.parse((await run(["status", "--json"])).out) as { night_lock: unknown };
		expect(json.night_lock).toBeNull();
		expect(hit(s.team, "GET", "/night")).toBe(false);
	});
});

describe("inflight", () => {
	test("human: both sections counted over both servers, every line labelled", async () => {
		s.configure();
		const res = await run(["inflight"]);
		expect(res.out).toBe(
			[
				"builders (2)",
				"  home\tOB-1\tbuilding\tOB\talice\tth-home\t-\trow 1",
				"  team\tSS-3\tqueued\tSS\tbob\tth-team\t-\trow 7",
				"leases (2)",
				"  home\tticket:OB-1\tob-1\tOB\talice\tth-home\t-",
				"  team\trepo:slashslash\tss-3\tSS\tbob\tth-team\t-",
				"",
			].join("\n"),
		);
	});

	test("--json is {rows, leases} with server on each entry; quiet is tickets then resources", async () => {
		s.configure();
		const json = JSON.parse((await run(["inflight", "--json"])).out) as { rows: Array<Record<string, unknown>>; leases: Array<Record<string, unknown>> };
		expect(json.rows.map((r) => [r.ticket, r.server])).toEqual([["OB-1", "home"], ["SS-3", "team"]]);
		expect(json.leases.map((l) => [l.resource, l.server])).toEqual([["ticket:OB-1", "home"], ["repo:slashslash", "team"]]);
		expect((await run(["inflight", "-q"])).out).toBe("OB-1\nSS-3\nticket:OB-1\nrepo:slashslash\n");
	});

	test("each server's rows and leases are named against that server's own project list", async () => {
		s.configure();
		// Team holds a row and a lease that name a project only home lists. Composed against the two lists combined,
		// they would show home's key OB; against team's own list, the lease shows its raw id and the row no project.
		s.team.spinoffs.push({ ...s.team.spinoffs[0]!, id: 9, ticket_ref: "OB-9", branch: "ob-9", agent_id: "ob-9", status: "launched" }); // refs-allowed
		s.team.leases.push({ ...s.team.leases[0]!, resource: "repo:personal", holder: "ob-9" });
		const json = JSON.parse((await run(["inflight", "--json"])).out) as {
			rows: Array<{ ticket: string; server: string; project: string | null }>;
			leases: Array<{ resource: string; server: string; project: string | null }>;
		};
		expect(json.rows.map((r) => [r.server, r.ticket, r.project])).toEqual([
			["home", "OB-1", "OB"], // refs-allowed
			["team", "SS-3", "SS"], // refs-allowed
			["team", "OB-9", null], // refs-allowed
		]);
		expect(json.leases.map((l) => [l.server, l.resource, l.project])).toEqual([
			["home", "ticket:OB-1", "OB"], // refs-allowed
			["team", "repo:slashslash", "SS"],
			["team", "repo:personal", "personal"],
		]);
	});

	test("nothing in flight only when both servers are empty", async () => {
		s.configure();
		s.home.spinoffs = [];
		s.home.leases = [];
		expect((await run(["inflight"])).out).toContain("  team\tSS-3");
		s.team.spinoffs = [];
		s.team.leases = [];
		expect((await run(["inflight"])).out).toBe("nothing in flight\n");
	});
});

describe("a failed server", () => {
	for (const [failed, other] of [["team", "home"], ["home", "team"]] as const) {
		test(`${failed} stopped: ${other}'s rows, one stderr line naming ${failed}, exit 1`, async () => {
			s.configure();
			const url = s[failed].url;
			s[failed].stop();
			const prefix = other === "home" ? "OB-" : "SS-";
			for (const argv of [["next"], ["status"], ["inflight"], ["next", "--json"], ["status", "--json"], ["inflight", "--json"]]) {
				const res = await run(argv);
				expect({ argv, code: res.code }).toEqual({ argv, code: 1 });
				const lines = res.err.trimEnd().split("\n");
				expect(lines).toHaveLength(1);
				expect(lines[0]!.startsWith(`error: the ${failed} server (${url}) failed: `)).toBe(true);
				expect(lines[0]!.endsWith(`; showing ${other} only`)).toBe(true);
				if (argv[0] === "status" && argv[1] === "--json") {
					const body = JSON.parse(res.out) as { servers: Array<{ server: string }> };
					expect(body.servers.map((b) => b.server)).toEqual([other]);
				} else if (argv[0] === "status") {
					expect(res.out).toContain(`[${other}]`);
					expect(res.out).not.toContain(`[${failed}]`);
				} else {
					if (argv[1] === "--json") JSON.parse(res.out);
					expect(res.out).toContain(prefix);
				}
				expect(res.out).not.toContain(`${failed}\t`);
			}
			const json = JSON.parse((await run(["next", "--json"])).out) as Array<{ server: string }>;
			expect(new Set(json.map((v) => v.server))).toEqual(new Set([other]));
		});
	}

	test("inflight with both servers still refuses an argument", async () => {
		s.configure();
		const res = await run(["inflight", "bogus"]);
		expect(res.code).toBe(2);
		expect(res.err).toContain("unexpected argument 'bogus'");
	});

	test("both stopped: exit 1, nothing on stdout, both servers named", async () => {
		s.configure();
		s.home.stop();
		s.team.stop();
		for (const argv of [["next"], ["status", "--json"], ["inflight"]]) {
			const res = await run(argv);
			expect({ code: res.code, out: res.out }).toEqual({ code: 1, out: "" });
			expect(res.err).toContain(s.home.url);
			expect(res.err).toContain(s.team.url);
		}
	});

	test("home failed: no night line, and no thread block", async () => {
		s.home.nightUntil = UNTIL;
		s.configure();
		s.home.stop();
		const res = await run(["status"]);
		expect(res.out.startsWith("[team]\n\nStatus")).toBe(true);
		expect(res.out).not.toContain("Threads");
		expect(res.out).not.toContain("Good night");
	});
});

describe("readBoth", () => {
	test("an error that is not an ApiError is rethrown, after both servers settle", async () => {
		const servers = new Servers(config());
		let teamDone = false;
		const read = readBoth(servers, async (client) => {
			if (client === servers.client("home")) throw new TypeError("a bug");
			await Bun.sleep(20);
			teamDone = true;
			return 1;
		});
		await expect(read).rejects.toBeInstanceOf(TypeError);
		expect(teamDone).toBe(true);
	});

	test("both failing is one AppError naming both", async () => {
		const servers = new Servers(config());
		const read = readBoth(servers, async () => {
			throw new ApiError("refused\nsecond line", 0, { unreachable: true });
		});
		const err = await read.catch((e: unknown) => e);
		expect(err).toBeInstanceOf(AppError);
		expect((err as Error).message).toContain(s.home.url);
		expect((err as Error).message).toContain(s.team.url);
		expect((err as Error).message).not.toContain("second line");
	});
});

describe("the merged deadline", () => {
	test("20s and 5s of retry unless OB_API_TIMEOUT_MS or OB_API_RETRY_MS is set", () => {
		expect(mergedClientLimits({})).toEqual({ timeoutMs: 20_000, retry: { totalMs: 5_000 } });
		expect(mergedClientLimits({ OB_API_TIMEOUT_MS: "9000", OB_API_RETRY_MS: "0" })).toEqual({});
	});

	/** Home answers at once; team never answers and keeps the signal the client gave it. */
	function hangingTeam(): { transport: (req: ApiRequest) => Promise<{ status: number; body: string }>; teamSignal: () => AbortSignal | undefined } {
		let signal: AbortSignal | undefined;
		const transport = (req: ApiRequest) => {
			if (req.url.startsWith(s.team.url)) {
				signal = req.signal;
				return new Promise<{ status: number; body: string }>(() => {});
			}
			const path = new URL(req.url).pathname;
			const body = path.endsWith("/night") ? { lock: null, recorded: false } : { items: [], triage_count: 0, focus_project: null };
			return Promise.resolve({ status: 200, body: JSON.stringify(body) });
		};
		return { transport, teamSignal: () => signal };
	}

	const settle = async () => {
		for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	};

	async function deadlineOf(argv: string[], before: number, after: number): Promise<{ aborted: [boolean, boolean]; res: Awaited<ReturnType<typeof run>> }> {
		const saved = process.env.OB_API_TIMEOUT_MS;
		delete process.env.OB_API_TIMEOUT_MS;
		s.configure();
		const { transport, teamSignal } = hangingTeam();
		jest.useFakeTimers();
		try {
			const pending = runCli(freshDbPath(), argv, { cwd: s.dir, api: { transport } });
			await settle();
			jest.advanceTimersByTime(before);
			await settle();
			const early = teamSignal()?.aborted ?? false;
			jest.advanceTimersByTime(after - before);
			await settle();
			const late = teamSignal()?.aborted ?? false;
			return { aborted: [early, late], res: await pending };
		} finally {
			jest.useRealTimers();
			if (saved !== undefined) process.env.OB_API_TIMEOUT_MS = saved;
		}
	}

	test("a team that never answers fails inside 20s and home's rows still print", async () => {
		const { aborted, res } = await deadlineOf(["next"], 19_999, 20_000);
		expect(aborted).toEqual([false, true]);
		expect(res.code).toBe(1);
		expect(res.err).toContain("error: the team server");
		expect(res.err).toContain("20000ms");
	});

	test("a single-server read keeps the default deadline", async () => {
		const { aborted, res } = await deadlineOf(["next", "--server", "team"], 20_000, 150_000);
		expect(aborted).toEqual([false, true]);
		expect(res.code).toBe(1);
	});

	// A looped drain or reconcile writes and may launch on each server, so it must not take the merged read's limits.
	for (const sub of ["reconcile", "drain"]) {
		test(`a looped ${sub} keeps the default deadline`, async () => {
			const argv = sub === "drain" ? ["spinoff", "drain", "--all"] : ["spinoff", "reconcile"];
			const { aborted, res } = await deadlineOf(argv, 20_000, 150_000);
			expect(aborted).toEqual([false, true]);
			expect(res.err).toContain("150000ms");
		});
	}
});
