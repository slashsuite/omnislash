// What `ob` does when it talks to two servers: a home server that holds this user's own projects and machine-wide
// state, and a team server that holds a shared team's projects.
//
// The servers file (`~/.config/ob/servers.jsonc`) names them. With `OMNISLASH_API` set, or no servers file, there is
// one server exactly as before and nothing here runs. With the file, every routed command is sent to ONE of the two,
// chosen here before its handler runs: a ref goes to the server whose `GET /projects` lists its key, a `--project`
// to the server that lists that project, and machine-wide state (the night lock, the flake holds, secrets, cpu and port leases) to
// home. Handlers never choose; they get the chosen client.
//
// There is one fallback and only one: a ref whose key names one server and which that server does not know (a 404)
// is asked of the other, because a moved item keeps its old ref as an alias. That lookup is a read, made before any
// write. An unreachable server is an error, never a reason to ask the other one.
import { isIntakeCommand, isRequestRef } from "../request-ref.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Flags } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import { stripJsonComments } from "../models-file.ts";
import type { Project } from "../project.ts";
import { inferProjectSpec } from "../project.ts";
import { DEFAULT_KEY } from "../refs.ts";
import { leaseKeyClass, normalizeLeaseResource } from "../../../../platform/cli-coord/src/lease.ts";
import { ApiClient, ApiError, type ApiDownload, type ApiRetry, type ApiTransport } from "./client.ts";
import { API_BASE_ENV, normalizeBase, readApiTokenFile, resolveApiBase, resolveApiToken } from "./config.ts";

/** Moves the servers file (tests point it at a path that does not exist). */
const SERVERS_FILE_ENV = "OB_SERVERS_FILE";
/** Moves the project map cache. */
const SERVERS_CACHE_ENV = "OB_SERVERS_CACHE_FILE";

export type ServerLabel = "home" | "team";
const LABELS: readonly ServerLabel[] = ["home", "team"];

export interface ServerEntry {
	label: ServerLabel;
	url: string;
	tokenFile: string;
	/** A Cloudflare Access pair file of its own. Absent: home uses the machine-wide pair, team sends none. */
	accessFile: string | null;
}

export interface ServersConfig {
	path: string;
	home: ServerEntry | null;
	team: ServerEntry | null;
}

/** `OB_SERVERS_FILE`, else `$XDG_CONFIG_HOME/ob/servers.jsonc` (`~/.config` when unset). */
function serversFilePath(env: NodeJS.ProcessEnv = process.env): string {
	const override = env[SERVERS_FILE_ENV]?.trim();
	if (override) return override;
	const config = env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".config");
	return join(config, "ob", "servers.jsonc");
}

/** `OB_SERVERS_CACHE_FILE`, else `$XDG_CACHE_HOME/ob/servers-projects.json` (`~/.cache` when unset). */
function serversCachePath(env: NodeJS.ProcessEnv = process.env): string {
	const override = env[SERVERS_CACHE_ENV]?.trim();
	if (override) return override;
	const cache = env.XDG_CACHE_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".cache");
	return join(cache, "ob", "servers-projects.json");
}

function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `~/x` is under HOME; a relative path is relative to the servers file. */
function expandPath(value: string, configPath: string): string {
	if (value === "~") return homedir();
	if (value.startsWith("~/")) return join(homedir(), value.slice(2));
	return isAbsolute(value) ? value : resolve(dirname(configPath), value);
}

function parseEntry(label: ServerLabel, raw: unknown, path: string): ServerEntry {
	if (!isObject(raw)) throw new AppError(`${path}: "${label}" must be an object with "url" and "token_file"`);
	for (const key of Object.keys(raw)) {
		if (key !== "url" && key !== "token_file" && key !== "access_file") {
			throw new AppError(`${path}: "${label}" has an unknown key "${key}" (expected url, token_file, access_file)`);
		}
	}
	if (typeof raw.url !== "string" || !raw.url.trim()) throw new AppError(`${path}: "${label}.url" must be the server's url`);
	if (typeof raw.token_file !== "string" || !raw.token_file.trim()) {
		throw new AppError(`${path}: "${label}.token_file" must name the file that holds this server's token`);
	}
	if (raw.access_file !== undefined && (typeof raw.access_file !== "string" || !raw.access_file.trim())) {
		throw new AppError(`${path}: "${label}.access_file" must name a file, or be left out`);
	}
	return {
		label,
		url: normalizeBase(raw.url.trim(), `${path} "${label}.url"`),
		tokenFile: expandPath(raw.token_file.trim(), path),
		accessFile: typeof raw.access_file === "string" ? expandPath(raw.access_file.trim(), path) : null,
	};
}

/** Parse a servers file's text. Throws a named AppError on anything malformed. Pure. */
export function parseServersConfig(text: string, path: string): ServersConfig {
	let raw: unknown;
	try {
		raw = JSON.parse(stripJsonComments(text));
	} catch (e) {
		throw new AppError(`${path} is not valid JSON with comments: ${(e as Error).message}`);
	}
	if (!isObject(raw)) throw new AppError(`${path}: the top level must be an object with "home" and/or "team"`);
	for (const key of Object.keys(raw)) {
		if (!(LABELS as readonly string[]).includes(key)) throw new AppError(`${path}: unknown key "${key}" (expected home, team)`);
	}
	const home = raw.home === undefined ? null : parseEntry("home", raw.home, path);
	const team = raw.team === undefined ? null : parseEntry("team", raw.team, path);
	if (!home && !team) throw new AppError(`${path} names no server: give "home", "team" or both`);
	return { path, home, team };
}

/** The servers file, or null when there is none. */
export function loadServersConfig(env: NodeJS.ProcessEnv = process.env): ServersConfig | null {
	const path = serversFilePath(env);
	if (!existsSync(path)) return null;
	return parseServersConfig(readFileSync(path, "utf8"), path);
}

/**
 * How this machine reaches its data. `OMNISLASH_API` wins over the servers file, and the servers file wins over the
 * `~/.omnislash_api_url` file. Null: not an API client.
 */
export type ApiMode = { kind: "single"; base: string } | { kind: "servers"; config: ServersConfig };

export function resolveApiMode(env: NodeJS.ProcessEnv = process.env): ApiMode | null {
	if (env[API_BASE_ENV]?.trim()) return { kind: "single", base: resolveApiBase()! };
	const config = loadServersConfig(env);
	if (config) return { kind: "servers", config };
	const base = resolveApiBase();
	return base ? { kind: "single", base } : null;
}

/**
 * The client for this machine's own state outside a routed command (usage names, model routes): the home server,
 * else the only server, else the one API base. Null when this machine is not an API client.
 */
export function homeApiClient(): ApiClient | null {
	const mode = resolveApiMode();
	if (!mode) return null;
	if (mode.kind === "single") return new ApiClient({ base: mode.base, token: resolveApiToken() });
	const set = new Servers(mode.config);
	return set.client(set.home ? "home" : "team");
}

function readAccessFile(path: string, label: ServerLabel): { id: string; secret: string } {
	let raw: { client_id?: unknown; client_secret?: unknown };
	try {
		raw = JSON.parse(readFileSync(path, "utf8")) as typeof raw;
	} catch (e) {
		throw new AppError(`the ${label} server's access_file ${path} could not be read as JSON: ${(e as Error).message}`);
	}
	if (typeof raw.client_id !== "string" || !raw.client_id || typeof raw.client_secret !== "string" || !raw.client_secret) {
		throw new AppError(`the ${label} server's access_file ${path} must hold {"client_id": "...", "client_secret": "..."}`);
	}
	return { id: raw.client_id, secret: raw.client_secret };
}

/** One project as the map keeps it. */
interface MapProject {
	id: string;
	name: string;
	key: string | null;
}

interface ProjectMapCache {
	urls: Partial<Record<ServerLabel, string>>;
	projects: Partial<Record<ServerLabel, MapProject[]>>;
}

const KEY_REF = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/;
const BARE_NUMBER = /^\d+$/;

/** One cached project entry, as MapProject needs it. */
function isMapProject(value: unknown): value is MapProject {
	const p = value as Partial<MapProject> | null;
	return typeof p?.id === "string" && typeof p.name === "string" && (p.key === null || typeof p.key === "string");
}

/** A per-project ref: a key, a dash and a number, case as typed. */
function isKeyRef(value: string | undefined): value is string {
	return value !== undefined && KEY_REF.test(value);
}

function isNotFound(err: unknown): boolean {
	return err instanceof ApiError && err.status === 404;
}

export interface ServersSeams {
	transport?: ApiTransport | undefined;
	download?: ApiDownload | undefined;
	/** The per-call deadline of every client; absent is the client's own default. */
	timeoutMs?: number | undefined;
	/** The short-outage retry of every client; absent is the client's own default. */
	retry?: Partial<ApiRetry> | undefined;
}

/** The two servers of one invocation. Clients are built on first use, so an unused server's token is never read. */
export class Servers {
	readonly config: ServersConfig;
	private readonly seams: ServersSeams;
	private readonly clients = new Map<ServerLabel, ApiClient>();
	private map: Record<ServerLabel, MapProject[]> | null = null;
	private mapFresh = false;

	constructor(config: ServersConfig, seams: ServersSeams = {}) {
		this.config = config;
		this.seams = seams;
	}

	get home(): ServerEntry | null {
		return this.config.home;
	}

	get team(): ServerEntry | null {
		return this.config.team;
	}

	/** The configured labels, home first. */
	labels(): ServerLabel[] {
		return LABELS.filter((l) => this.config[l] !== null);
	}

	/** Home when there is one, else team: where a command with nothing to route by goes. */
	defaultLabel(): ServerLabel {
		return this.config.home ? "home" : "team";
	}

	/** `home (https://...)`, for messages. */
	describe(label: ServerLabel): string {
		const entry = this.config[label];
		return entry ? `${label} (${entry.url})` : label;
	}

	/** The label of a client this object built, or null for any other client. */
	labelOf(client: ApiClient): ServerLabel | null {
		for (const [label, built] of this.clients) if (built === client) return label;
		return null;
	}

	client(label: ServerLabel): ApiClient {
		const cached = this.clients.get(label);
		if (cached) return cached;
		const entry = this.config[label];
		if (!entry) throw new AppError(`no ${label} server in ${this.config.path}`);
		const client = new ApiClient({
			base: entry.url,
			token: readApiTokenFile(entry.tokenFile),
			// Home keeps the machine-wide Access pair when it names none; a team server never gets that pair.
			access: entry.accessFile ? readAccessFile(entry.accessFile, label) : label === "home" ? undefined : null,
			transport: this.seams.transport,
			download: this.seams.download,
			timeoutMs: this.seams.timeoutMs,
			retry: this.seams.retry,
		});
		this.clients.set(label, client);
		return client;
	}

	// --- the project map ----------------------------------------------------------------------------

	private readCache(): Record<ServerLabel, MapProject[]> | null {
		const path = serversCachePath();
		if (!existsSync(path)) return null;
		try {
			const raw = JSON.parse(readFileSync(path, "utf8")) as ProjectMapCache;
			const out: Record<ServerLabel, MapProject[]> = { home: [], team: [] };
			for (const label of LABELS) {
				// A cache written for other servers (the file changed) is no cache at all.
				if ((raw.urls?.[label] ?? null) !== (this.config[label]?.url ?? null)) return null;
				const list: unknown = raw.projects?.[label] ?? [];
				if (!Array.isArray(list) || !list.every(isMapProject)) return null;
				out[label] = list;
			}
			return out;
		} catch {
			return null;
		}
	}

	private writeCache(map: Record<ServerLabel, MapProject[]>): void {
		const path = serversCachePath();
		const body: ProjectMapCache = { urls: {}, projects: {} };
		for (const label of this.labels()) {
			body.urls[label] = this.config[label]!.url;
			body.projects[label] = map[label];
		}
		try {
			mkdirSync(dirname(path), { recursive: true });
			const tmp = `${path}.${process.pid}.tmp`;
			writeFileSync(tmp, `${JSON.stringify(body)}\n`);
			renameSync(tmp, path);
		} catch {
			// A cache that cannot be written costs a fetch next time, nothing more.
		}
	}

	/** Forget the cached map (a project was added, renamed or removed). */
	dropProjectCache(): void {
		this.map = null;
		this.mapFresh = false;
		rmSync(serversCachePath(), { force: true });
	}

	/** Fetch both servers' `GET /projects`. A server that fails is reported, not skipped. */
	private async fetchMap(): Promise<{ map: Record<ServerLabel, MapProject[]>; failed: Partial<Record<ServerLabel, Error>> }> {
		const map: Record<ServerLabel, MapProject[]> = { home: [], team: [] };
		const failed: Partial<Record<ServerLabel, Error>> = {};
		await Promise.all(
			this.labels().map(async (label) => {
				try {
					const res = await this.client(label).projects();
					map[label] = res.projects.map((p: Project) => ({ id: p.id, name: p.name, key: p.key ?? null }));
				} catch (err) {
					failed[label] = err as Error;
				}
			}),
		);
		return { map, failed };
	}

	private matches(label: ServerLabel, spec: string): MapProject | undefined {
		const want = spec.toLowerCase();
		return this.map?.[label].find((p) => p.id.toLowerCase() === want || p.name.toLowerCase() === want || p.key?.toLowerCase() === want);
	}

	private found(spec: string): ServerLabel[] {
		return this.labels().filter((label) => this.matches(label, spec) !== undefined);
	}

	/**
	 * The server whose `/projects` lists `spec` (an id, a name or a ref key, any case), or null when neither does.
	 * Read from the cache first; a miss refetches both servers once. A spec both servers list is refused, naming both.
	 */
	async projectServer(spec: string): Promise<ServerLabel | null> {
		if (this.labels().length === 1) return this.labels()[0]!;
		if (!this.map) this.map = this.readCache();
		let hits = this.map ? this.found(spec) : [];
		let failed: Partial<Record<ServerLabel, Error>> = {};
		if (hits.length === 0 && !this.mapFresh) {
			const fetched = await this.fetchMap();
			failed = fetched.failed;
			this.map = fetched.map;
			this.mapFresh = true;
			// A failed server's half is empty here, so it never matches, and a half map is never cached.
			if (Object.keys(failed).length === 0) this.writeCache(fetched.map);
			hits = this.found(spec);
		}
		if (hits.length > 1) {
			throw new AppError(
				`project '${spec}' is listed by both ${this.describe("home")} and ${this.describe("team")}; ob cannot tell which one you mean. Rename or re-key it on one of them.`,
			);
		}
		if (hits.length === 1) return hits[0]!;
		const down = LABELS.find((label) => failed[label]);
		if (down) throw failed[down]!;
		return null;
	}

	/** The server for a project spec, or the default when neither lists it (the server then says what it knows). */
	async serverForProject(spec: string): Promise<ServerLabel> {
		return (await this.projectServer(spec)) ?? this.defaultLabel();
	}

	/**
	 * The server that holds `ref`. A `KEY-n` ref goes to the server listing KEY; when that server answers 404, the
	 * other one is asked (an alias left by a move). A bare number is home's internal id: found on both servers it is
	 * refused naming both, found on team only it is refused with the team ref to use instead.
	 */
	async refServer(ref: string): Promise<ServerLabel> {
		const labels = this.labels();
		if (labels.length === 1) return labels[0]!;
		const key = KEY_REF.exec(ref);
		if (key) {
			// An item with no project carries the default key, which no project lists: it is home's.
			const primary = key[1]!.toUpperCase() === DEFAULT_KEY ? this.defaultLabel() : await this.serverForProject(key[1]!);
			const other: ServerLabel = primary === "home" ? "team" : "home";
			try {
				await this.client(primary).item(ref);
				return primary;
			} catch (err) {
				if (!isNotFound(err)) throw err;
			}
			try {
				await this.client(other).item(ref);
				return other;
			} catch (err) {
				if (!isNotFound(err)) throw err;
			}
			// Neither knows it: the key's own server answers, with its own 404.
			return primary;
		}
		if (BARE_NUMBER.test(ref)) {
			const look = async (label: ServerLabel) => {
				try {
					return (await this.client(label).item(ref)).item;
				} catch (err) {
					if (isNotFound(err)) return null;
					throw err;
				}
			};
			const [home, team] = await Promise.all([look("home"), look("team")]);
			if (home && team) {
				throw new AppError(
					`'${ref}' names an item on both servers: ${home.ref ?? home.id} on ${this.describe("home")} and ${team.ref ?? team.id} on ${this.describe("team")}. Ask for it by its ref.`,
				);
			}
			if (team) {
				throw new AppError(
					`'${ref}' is not an item on ${this.describe("home")}; a bare number means a home item. On ${this.describe("team")} it is ${team.ref ?? team.id}: ask for that ref.`,
				);
			}
			return "home";
		}
		return this.defaultLabel();
	}
}

// --- the routing table ------------------------------------------------------------------------------

/**
 * How each routed command picks its server.
 *
 *   ref     : the server holding the item it names (`refServer`); with no ref-shaped argument, as `flag`.
 *   project : `--project`/`--repo` (and for `add` the project this checkout infers); else as `flag`.
 *   home    : the home server, always. With no home configured it is refused (`memory` writes its file and skips).
 *   merge   : a cross-project read. Both servers, shown together, when both are configured and no `--server`,
 *             `--project` or `--repo` names one; else as `flag`.
 *   lease   : by the lease's class: cpu, port and flake are home's; ticket and repo follow their project.
 *   flag    : `--server`, else `--project`/`--repo`, else home (or the only server).
 */
export type ServerRule = "ref" | "project" | "home" | "merge" | "lease" | "flag";

export const SERVER_RULES: Readonly<Record<string, ServerRule>> = {
	backup: "flag",
	db: "flag",
	cert: "flag",
	next: "merge",
	list: "flag",
	show: "ref",
	add: "project",
	link: "ref",
	edit: "ref",
	rm: "ref",
	today: "ref",
	order: "ref",
	focus: "flag",
	close: "ref",
	reopen: "ref",
	start: "ref",
	ready: "ref",
	block: "ref",
	unblock: "ref",
	state: "ref",
	note: "ref",
	tag: "ref",
	untag: "ref",
	"signin": "flag",
	"whoami": "flag",
	"signout": "flag",
	"review-intake": "flag",
	release: "flag",
	tags: "flag",
	search: "flag",
	status: "merge",
	agent: "ref",
	// The registry of this machine's agents, its role threads and their inboxes are the user's, so they are home's.
	agents: "home",
	inflight: "merge",
	lease: "lease",
	ports: "home",
	secret: "home",
	creds: "home",
	// A project's secrets live on the server that holds the project.
	env: "project",
	cloudflare: "flag",
	config: "project",
	issue: "flag",
	triage: "project",
	spinoff: "ref",
	project: "project",
	wiki: "flag",
	brief: "flag",
	log: "flag",
	jobs: "flag",
	alerts: "flag",
	decision: "flag",
	staff: "flag",
	capability: "flag",
	doc: "flag",
	plan: "flag",
	learning: "flag",
	memory: "home",
	roadmap: "flag",
	standup: "flag",
	person: "flag",
	whois: "flag",
	tournament: "flag",
	ci: "flag",
	github: "flag",
	overnight: "flag",
	"review-miss": "flag",
	machine: "flag",
	schedule: "flag",
	night: "home",
	flake: "home",
	review: "flag",
	cursor: "flag",
	"test-user": "flag",
	sync: "flag",
	deploy: "flag",
	t3: "home",
	role: "home",
	send: "home",
	inbox: "home",
};

/** `spinoff` subcommands whose second word is a ticket ref. */
const SPINOFF_REF_SUBS = new Set([
	"handoff",
	"ready",
	"reopen",
	"resume",
	"sendback",
	"brief",
	"state",
	"phase",
	"show",
	"abandon",
	"queue",
	"trial",
	"check",
	"overlap",
	"cleanup",
	"reclaim",
]);
/** `spinoff` subcommands that name a row by its id, which carries no ticket to route by. */
const SPINOFF_ROW_SUBS = new Set(["claim", "stamp", "land"]);
/**
 * `spinoff` loops over every row. `drain` and `reconcile` run once on each server with both configured and no
 * `--server`; `sweep` runs once, over both servers' projects; `watch` is refused over the API, so it goes to the default server only to be refused there.
 */
const SPINOFF_LOOPS = new Set(["watch", "drain", "reconcile", "sweep"]);
/** The loops that cover both servers. */
const SPINOFF_LOOPED = new Set(["drain", "reconcile", "sweep"]);

export interface RouteInput {
	command: string;
	args: string[];
	flags: Flags;
	cwd: string;
}

export interface Route {
	/** The chosen server. Null only for `memory` with no home: the local file is written and the item skipped. */
	label: ServerLabel | null;
	/** One stderr line to print before the command runs. */
	notice?: string;
	/** Read both servers and show them together; `label` is then home. */
	merged?: boolean;
	/** Run the command once on each server, home then team; `label` is then home. */
	looped?: boolean;
}

/** Where to look in the guide, named by every refusal for a server that is not configured. */
function setupHint(path: string): string {
	return `add a "home" entry ({"url": ..., "token_file": ...}) to ${path}; see "Running standalone" in apps/cli/docs/guide.md`;
}

function parseServerFlag(value: string | undefined, servers: Servers): ServerLabel | null {
	if (value === undefined) return null;
	if (value !== "home" && value !== "team") throw new UsageError(`--server must be home or team, not '${value}'`);
	if (!servers.config[value]) throw new UsageError(`--server ${value}: ${servers.config.path} names no ${value} server`);
	return value;
}

function strictHome(servers: Servers, what: string, server: ServerLabel | null): Route {
	if (server === "team") throw new UsageError(`${what} lives on the home server, so --server team does not apply`);
	if (!servers.home) throw new AppError(`${what} lives on the home server, and ${servers.config.path} names none: ${setupHint(servers.config.path)}`);
	return { label: "home" };
}

/** Where a command that names no ticket goes: the only server, and with both configured it needs `--server`. */
function soleServer(servers: Servers, what: string): ServerLabel {
	if (servers.home && servers.team) throw new UsageError(`${what} names no ticket to route by: pass --server home or --server team`);
	return servers.defaultLabel();
}

async function byFlags(servers: Servers, flags: Flags, server: ServerLabel | null, inferred?: string): Promise<ServerLabel> {
	if (server) return server;
	const project = flags.project ?? flags.repo ?? inferred;
	if (project) return servers.serverForProject(project);
	return servers.defaultLabel();
}

function flagString(flags: Flags, key: string): string | undefined {
	const v = (flags as unknown as Record<string, unknown>)[key];
	return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** The ref a `ref` command names, or undefined when it names none. */
function refOf(command: string, args: string[], flags: Flags): string | undefined {
	if (command === "agent") {
		const sub = args[0];
		const id = flagString(flags, "ticket") ?? flagString(flags, "id") ?? (sub === "heartbeat" || sub === "done" ? args[1] : undefined);
		// A builder id is the lowercase ref in a repo outside ob, and a branch name in ob's own.
		return isKeyRef(id) ? id.toUpperCase() : undefined;
	}
	if (command === "spinoff") {
		if (isKeyRef(args[0])) return args[0];
		if (args[0] !== undefined && SPINOFF_REF_SUBS.has(args[0]) && isKeyRef(args[1])) return args[1];
		return undefined;
	}
	const first = args[0];
	if (first === undefined) return undefined;
	return isKeyRef(first) || BARE_NUMBER.test(first) ? first : undefined;
}

/**
 * Pick the server one invocation goes to. Throws a named refusal for a command the configured servers cannot serve.
 * `flags.server` is read here; run.ts strips it before the handler sees the flags.
 */
export async function chooseServer(servers: Servers, input: RouteInput): Promise<Route> {
	const { command, args, flags } = input;
	const server = parseServerFlag(flags.server, servers);
	const rule: ServerRule = SERVER_RULES[command] ?? "flag";
	switch (rule) {
		case "home": {
			if (command === "memory" && !servers.home && server !== "team") {
				const add = args[0] === "add";
				return {
					label: null,
					...(add ? { notice: `note: ob memory wrote the local file only: the learning item lives on the home server and ${servers.config.path} names none` } : {}),
				};
			}
			return strictHome(servers, `ob ${command}`, server);
		}
		case "merge": {
			const explicit = server !== null || (flags.project ?? flags.repo) !== undefined;
			if (servers.home && servers.team && !explicit) return { label: "home", merged: true };
			return { label: await byFlags(servers, flags, server) };
		}
		case "lease": {
			const sub = args[0];
			const raw = sub === "acquire" || sub === "run" || sub === "release" || sub === "heartbeat" ? args[1] : undefined;
			if (raw) {
				const resource = normalizeLeaseResource(raw);
				const cls = leaseKeyClass(resource);
				const value = resource.slice(resource.indexOf(":") + 1);
				if (cls === "cpu" || cls === "port" || cls === "flake") return strictHome(servers, `a ${cls}: lease (${resource})`, server);
				if (server) return { label: server };
				if (cls === "ticket" && value) return { label: await servers.refServer(isKeyRef(value) ? value.toUpperCase() : value) };
				if (cls === "repo" && value) return { label: await servers.serverForProject(value) };
				if (cls === "worktree" || cls === "spinoff" || cls === "role-delivery") return { label: soleServer(servers, `a ${cls}: lease (${resource})`) };
			}
			return { label: await byFlags(servers, flags, server) };
		}
		case "ref": {
			if (command === "spinoff" && !server && args[0] !== undefined && SPINOFF_LOOPS.has(args[0])) {
				if (servers.home && servers.team && SPINOFF_LOOPED.has(args[0])) return { label: servers.defaultLabel(), looped: true };
				return { label: servers.defaultLabel() };
			}
			if (command === "spinoff" && !server && args[0] !== undefined && SPINOFF_ROW_SUBS.has(args[0])) return { label: soleServer(servers, `ob spinoff ${args[0]} --id`) };
			const ref = server ? undefined : refOf(command, args, flags);
			if (ref) return { label: await servers.refServer(ref) };
			return { label: await byFlags(servers, flags, server) };
		}
		case "project": {
			let inferred: string | undefined;
			if (command === "add" && !server && !flags.project && !flags.repo) inferred = inferProjectSpec(input.cwd)?.name;
			if (command === "project" && !server && args[0] !== undefined && !["add", "list", "create", "show"].includes(args[0]) && args[1]
				&& !isIntakeCommand(args[0]) && !(args[0] === "edit" && isRequestRef(args[1]))) inferred = args[1];
			return { label: await byFlags(servers, flags, server, inferred) };
		}
		case "flag":
			return { label: await byFlags(servers, flags, server) };
	}
}
