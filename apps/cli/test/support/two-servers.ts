// Two fake ob API servers (home and team) on 127.0.0.1 and a servers file naming them, for the tests of how ob
// routes each command between the two. Offline by construction: both are real Bun servers bound to loopback.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OB_API_PREFIX } from "../../src/api/contract.ts";

interface SeenRequest {
	method: string;
	/** The route after the API prefix, query string dropped. */
	path: string;
	search: string;
	body: string;
	auth: string | null;
	accessId: string | null;
	/** When it arrived, on one clock for both servers, so a test can order requests across them. */
	at: number;
}

interface FakeProject {
	id: string;
	name: string;
	key: string | null;
}

interface FakeItem {
	id: string;
	ref: string | null;
	title: string;
}

interface FakeServer {
	label: "home" | "team";
	url: string;
	seen: SeenRequest[];
	projects: FakeProject[];
	/** Items by every name they answer to (ref, alias or id). */
	items: Map<string, FakeItem>;
	/** The good-night lock's end time this server answers `GET /night` with, or null for no lock. */
	nightUntil: string | null;
	/** What `GET /next` answers: the queue in this server's order and its triage count. */
	next: { items: Array<Record<string, unknown>>; triage_count: number };
	/** The `StatusSnapshot` `GET /status` answers with, as `{status: ...}`. */
	status: Record<string, unknown>;
	/** The rows `GET /spinoffs` answers with. */
	spinoffs: Array<Record<string, unknown>>;
	/** The rows `GET /leases` answers with. */
	leases: Array<Record<string, unknown>>;
	/**
	 * Answers for routes this file does not model, by `"<METHOD> <path>"` (query string dropped). Each is given the
	 * parsed request body (`{}` for a GET) and returns the JSON body to send, or a `{status, body}` pair for an error.
	 */
	routes: Map<string, (body: Record<string, unknown>, search: string) => unknown>;
	stop(): void;
	/** Every request that was not a GET. */
	writes(): SeenRequest[];
}

/** What a route this file does not model answers: every list any command reads, empty. */
const EMPTY = {
	items: [],
	agents: [],
	secrets: [],
	credentials: [],
	leases: [],
	swept: [],
	spinoffs: [],
	teams: [],
	commands: [],
	fired: [],
	skipped: [],
	deferred: [],
	failed: [],
	triage_count: 0,
	focus_project: null,
	lock: null,
	recorded: false,
};

function itemView(item: FakeItem): Record<string, unknown> {
	return {
		id: item.id,
		ref: item.ref,
		aliases: [],
		type: "task",
		title: item.title,
		status: "open",
		priority: null,
		effective_priority: "medium",
		project: null,
		tags: [],
		links: [],
		notes: [],
		references: [],
		created_at: "2026-12-01T00:00:00Z",
		updated_at: "2026-12-01T00:00:00Z",
	};
}

/** An empty `StatusSnapshot`: every list empty, no deploy, no frontier. */
function emptyStatus(): Record<string, unknown> {
	return {
		agents: [],
		needs_review: [],
		working: [],
		in_flight_prs: [],
		blocked: [],
		live_deploy: null,
		focus: [],
		frontier: null,
		frontier_note: null,
		journal: [],
		completed_spinoffs: [],
	};
}

/** One `ItemView` as `GET /next` answers it. */
export function nextItem(ref: string, title: string, priority = "medium", project: string | null = null): Record<string, unknown> {
	return {
		id: ref,
		ref,
		type: "task",
		title,
		status: "open",
		priority: null,
		effective_priority: priority,
		today_rank: null,
		queue_rank: null,
		project,
		kind: null,
		block_reason: null,
		block_owner: null,
		created_at: "2026-12-01T00:00:00Z",
		updated_at: "2026-12-01T00:00:00Z",
		closed_at: null,
	};
}

/** What a route override returns to answer with an API error instead of a body. */
export class ErrorAnswer {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly message: string,
	) {}
}

function fakeServer(label: "home" | "team"): FakeServer {
	const seen: SeenRequest[] = [];
	const projects: FakeProject[] = [];
	const items = new Map<string, FakeItem>();
	const json = (status: number, body: unknown) =>
		new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const url = new URL(req.url);
			const path = url.pathname.startsWith(OB_API_PREFIX) ? url.pathname.slice(OB_API_PREFIX.length) : url.pathname;
			const body = req.method === "GET" ? "" : await req.text();
			seen.push({
				method: req.method,
				path,
				search: url.search,
				body,
				auth: req.headers.get("authorization"),
				accessId: req.headers.get("cf-access-client-id"),
				at: Bun.nanoseconds(),
			});
			const override = fake.routes.get(`${req.method} ${path}`);
			if (override) {
				const answer = override(body ? (JSON.parse(body) as Record<string, unknown>) : {}, url.search);
				if (answer instanceof ErrorAnswer) return json(answer.status, { error: { code: answer.code, message: answer.message } });
				return json(200, answer);
			}
			if (req.method === "GET" && path === "/night") {
				const until = fake.nightUntil;
				return json(200, { lock: until ? { until, started_at: "2026-12-01T22:00:00Z", started_host: label } : null, recorded: until !== null });
			}
			if (req.method === "GET" && path === "/spinoffs/config") return json(200, { config: {} });
			if (req.method === "GET" && path === "/next") return json(200, { ...fake.next, focus_project: null });
			if (req.method === "GET" && path === "/status") return json(200, { status: fake.status });
			if (req.method === "GET" && path === "/spinoffs") return json(200, { spinoffs: fake.spinoffs });
			if (req.method === "GET" && path === "/leases") return json(200, { leases: fake.leases, swept: [] });
			if (req.method === "GET" && path === "/projects") return json(200, { projects: projects.map((p) => ({ ...p, kind: "side", git_remote: null })) });
			if (req.method === "GET" && path.startsWith("/items/")) {
				const id = decodeURIComponent(path.slice("/items/".length));
				const item = items.get(id) ?? items.get(id.toUpperCase());
				if (!item) return json(404, { error: { code: "not_found", message: `no item '${id}'` } });
				return json(200, { item: itemView(item) });
			}
			if (req.method === "POST" && path === "/items") {
				const id = `${label}-new`;
				return json(200, { id, item: itemView({ id, ref: null, title: "new" }) });
			}
			if (req.method === "POST" && path === "/leases") {
				const parsed = JSON.parse(body || "{}") as { resource?: string; holder?: string };
				return json(200, { resource: parsed.resource ?? "", ok: true, holder: parsed.holder ?? "someone", expires_at: "2026-12-02T00:00:00Z" });
			}
			if (req.method === "GET") return json(200, EMPTY);
			// A write on one item (`/items/<id>/tags` and the like) answers with that item's id, as emitId reads it.
			const itemWrite = /^\/items\/([^/]+)\//.exec(path);
			return json(200, { ...EMPTY, ok: true, id: itemWrite ? decodeURIComponent(itemWrite[1]!) : null, ref: null });
		},
	});
	const fake: FakeServer = {
		label,
		url: `http://127.0.0.1:${server.port}`,
		seen,
		projects,
		items,
		nightUntil: null,
		next: { items: [], triage_count: 0 },
		status: emptyStatus(),
		spinoffs: [],
		leases: [],
		routes: new Map(),
		stop: () => server.stop(true),
		writes: () => seen.filter((s) => s.method !== "GET"),
	};
	return fake;
}

export interface TwoServers {
	home: FakeServer;
	team: FakeServer;
	dir: string;
	/** Write the servers file naming `which` (default both) and point OB_SERVERS_FILE at it. */
	configure(which?: Array<"home" | "team">, extra?: Partial<Record<"home" | "team", Record<string, string>>>): string;
	/** Undo every env change and stop both servers. */
	close(): void;
}

const ENV_KEYS = [
	"OB_SERVERS_FILE",
	"OB_SERVERS_CACHE_FILE",
	"OMNISLASH_API_ACCESS_FILE",
	"OMNISLASH_API_ACCESS_CLIENT_ID",
	"OMNISLASH_API_ACCESS_CLIENT_SECRET",
	"OMNISLASH_API_TOKEN",
	"OMNISLASH_MEMORY_PATH",
	"OB_API_RETRY_MS",
] as const;

export function twoServers(): TwoServers {
	const saved = new Map<string, string | undefined>(ENV_KEYS.map((k) => [k, process.env[k]]));
	const dir = mkdtempSync(join(tmpdir(), "ob-servers-"));
	const home = fakeServer("home");
	const team = fakeServer("team");
	writeFileSync(join(dir, "home.token"), "home-token-value\n", { mode: 0o600 });
	writeFileSync(join(dir, "team.token"), "team-token-value\n", { mode: 0o600 });
	process.env.OB_SERVERS_CACHE_FILE = join(dir, "cache", "servers-projects.json");
	// No machine-wide Access pair unless a test sets one.
	process.env.OMNISLASH_API_ACCESS_FILE = join(dir, "no-such-access.json");
	delete process.env.OMNISLASH_API_ACCESS_CLIENT_ID;
	delete process.env.OMNISLASH_API_ACCESS_CLIENT_SECRET;
	delete process.env.OMNISLASH_API_TOKEN;
	process.env.OMNISLASH_MEMORY_PATH = join(dir, "MEMORY.md");
	// A stopped server is refused at once, not retried for 30s.
	process.env.OB_API_RETRY_MS = "0";
	return {
		home,
		team,
		dir,
		configure(which = ["home", "team"], extra = {}) {
			const entries = which.map((label) => {
				const server = label === "home" ? home : team;
				const entry = { url: server.url, token_file: `${label}.token`, ...extra[label] };
				return `  // the ${label} server\n  "${label}": ${JSON.stringify(entry)}`;
			});
			const path = join(dir, "servers.jsonc");
			writeFileSync(path, `{\n${entries.join(",\n")}\n}\n`);
			process.env.OB_SERVERS_FILE = path;
			return path;
		},
		close() {
			home.stop();
			team.stop();
			for (const [k, v] of saved) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
			rmSync(dir, { recursive: true, force: true });
		},
	};
}
