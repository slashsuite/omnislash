// ob 353: what `ob` does when this machine is an API client.
//
// This is the whole of the client's routing, and it runs BEFORE any database is opened. A known HANDLER
// has two outcomes (416 killed the unrouted third class):
//
//   1. the command is routed  -> its API handler makes one typed call and renders the answer.
//   2. it is local-only       -> it runs here (`daemon`, which touches no tracker data) or refuses BY NAME.
// unroutedRefusal is the safety net for a HANDLER added without classification.
//
// No branch below asks where the machine is, and none of them opens a store. That is map decision D2: one
// data path, or a loud refusal.
import type { Database } from "bun:sqlite";
import type { Ctx, Flags } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import { modeFromFlags, printedBytes, warn, type Mode } from "../output.ts";
import { refuseAtNight } from "../night.ts";
import type { Store } from "../db/store.ts";
import { ApiClient, type ApiDownload, type ApiTransport } from "./client.ts";
import { resolveApiToken } from "./config.ts";
import { chooseServer, Servers, type ServersConfig } from "./servers.ts";
import { mergedClientLimits } from "./merged-reads.ts";
import { API_HANDLERS, type ApiCtx } from "./client-handlers.ts";
import { isApiRouted, localOnly, localOnlyRefusal, localStoreRefusal, unroutedRefusal } from "./routing.ts";

export interface RunApiOptions {
	command: string;
	args: string[];
	flags: Flags;
	base: string;
	/** Injected by tests so the suite reaches no network; production uses fetch. */
	transport?: ApiTransport | undefined;
	/** OB-1808: the byte-stream seam for files. Tests inject; production omits. */
	download?: ApiDownload | undefined;
	/** Injected by tests so a token file is never needed to exercise the routing. */
	token?: string | undefined;
	cwd?: string | undefined;
	git?: (cwd: string) => { branch?: string | undefined; worktree?: string | undefined };
	/** The local handler for a LOCAL_ONLY "run" command, injected so this module imports no command. */
	localHandler?: (ctx: Ctx) => void | Promise<void>;
	/**
	 * OS-290: set when the command is a command plugin's. It runs here like a local-only command (real
	 * handler, a db and store that refuse by name) and is never sent to the server or refused as unrouted.
	 */
	pluginHandler?: ((ctx: Ctx) => void | Promise<void>) | undefined;
	/**
	 * A command plugin's own API handler. When set it wins over `pluginHandler`: it gets a real API
	 * client and runs like a routed core command, without being in API_ROUTED_COMMANDS.
	 */
	pluginApiHandler?: ((ctx: ApiCtx) => void | Promise<void>) | undefined;
	/** 420: google-auth seams. Tests inject; production omits and the real loopback runs. */
	googleAuth?: ApiCtx["googleAuth"] | undefined;
	/** ob 636: ssh seam for `ob deploy run`. Tests inject; production omits. */
	deploySsh?: ApiCtx["deploySsh"] | undefined;
	/** OS-332: the omnislash-sha check's seams. Tests inject; production omits. */
	deployShaCheck?: ApiCtx["deployShaCheck"] | undefined;
	cloudflareFetch?: ApiCtx["cloudflareFetch"] | undefined;
	/** OB-1808: how a client waits on a host job. Tests inject; production omits. */
	hostJobWait?: ApiCtx["hostJobWait"] | undefined;
	/** Set when servers.jsonc names a home and a team server: each command then goes to the one servers.ts picks. */
	servers?: ServersConfig | undefined;
}

/**
 * A handle and a store that CANNOT be used, for the local-only commands that run on an API client.
 *
 * `daemon` renders launchd plists and shells out to launchctl; it reads no tracker data, which is why it
 * still runs here. It is handed these rather than a real connection so that if it (or anything it grows
 * into) ever reaches for the data, it says so by name instead of opening a second path to it. Same device
 * as ob 337's unusableSqliteHandle, for the same reason.
 */
export function unreachableStore(command: string): Store {
	const refuse = (prop: string): never => {
		throw new AppError(localStoreRefusal(command, `store.${prop}`));
	};
	return new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "kind") return "api-client";
				if (prop === "close") return async () => {};
				if (prop === Symbol.toStringTag) return "UnreachableStore";
				return refuse(String(prop));
			},
			has() {
				return false;
			},
			set(_t, prop) {
				return refuse(String(prop));
			},
		},
	) as unknown as Store;
}

export function unreachableDatabase(command: string): Database {
	const refuse = (prop: string): never => {
		throw new AppError(localStoreRefusal(command, `db.${prop}`));
	};
	return new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "close") return () => {};
				if (prop === "inTransaction") return false;
				if (prop === Symbol.toStringTag) return "UnreachableDatabase";
				return refuse(String(prop));
			},
			has() {
				return false;
			},
			set(_t, prop) {
				return refuse(String(prop));
			},
		},
	) as unknown as Database;
}

function defaultGit(cwd: string): { branch?: string | undefined; worktree?: string | undefined } {
	const read = (args: string[]): string | undefined => {
		try {
			const p = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
			if (p.exitCode !== 0) return undefined;
			const out = new TextDecoder().decode(p.stdout).trim();
			return out.length > 0 ? out : undefined;
		} catch {
			return undefined;
		}
	};
	return { branch: read(["rev-parse", "--abbrev-ref", "HEAD"]), worktree: read(["rev-parse", "--show-toplevel"]) };
}

/** Run a handler on this machine with a db and store that refuse by name: local-only commands and command plugins. */
export async function runWithRefusingStore(
	command: string,
	handler: (ctx: Ctx) => void | Promise<void>,
	mode: Mode,
	flags: Flags,
	args: string[],
): Promise<number> {
	const ctx: Ctx = {
		db: unreachableDatabase(command),
		store: unreachableStore(command),
		dbPath: "",
		mode,
		flags,
		args,
	};
	try {
		await handler(ctx);
		return ctx.exit ?? 0;
	} catch (err) {
		process.stderr.write(`error: ${(err as Error).message}\n`);
		return err instanceof UsageError ? 2 : 1;
	}
}

/** Run one invocation against the API. Returns the process exit code; never opens a database. */
export async function runApi(options: RunApiOptions): Promise<number> {
	const { command, args, flags, base } = options;
	const mode: Mode = modeFromFlags(flags);

	if (options.pluginApiHandler) return await runApiHandler(options, mode, options.pluginApiHandler);
	if (options.pluginHandler) return await runWithRefusingStore(command, options.pluginHandler, mode, flags, args);

	const local = localOnly(command);
	if (local && local.disposition === "refuse") {
		process.stderr.write(`error: ${localOnlyRefusal(command, local.reason, local.where)}\n`);
		return 1;
	}
	if (!local && !isApiRouted(command)) {
		process.stderr.write(`error: ${unroutedRefusal(command, base)}\n`);
		return 1;
	}

	if (local) {
		// A local-only command that needs no tracker data. It gets handles that refuse by name rather than
		// a connection, so "runs locally" can never quietly become "opened a second path to the data".
		const handler = options.localHandler;
		if (!handler) {
			process.stderr.write(`error: ${localOnlyRefusal(command, local.reason, local.where)}\n`);
			return 1;
		}
		return await runWithRefusingStore(command, handler, mode, flags, args);
	}

	return await runApiHandler(options, mode, API_HANDLERS[command]!);
}

/** Build the API client and ctx, run one API handler, and map its outcome to an exit code. */
async function runApiHandler(options: RunApiOptions, mode: Mode, handler: (ctx: ApiCtx) => void | Promise<void>): Promise<number> {
	const { command, args, base } = options;
	const cwd = options.cwd ?? process.cwd();
	let client: ApiClient;
	let servers: Servers | undefined;
	// `--server` is read by servers.ts and never reaches a handler.
	const { server: _server, ...flags } = options.flags;
	// The night lock is the user's, so it is read from home; with two servers and no home there is none to read.
	let readNight: (() => Promise<string | null>) | null;
	let merged = false;
	let looped = false;
	try {
		if (options.servers) {
			servers = new Servers(options.servers, { transport: options.transport, download: options.download });
			const route = await chooseServer(servers, { command, args, flags: options.flags, cwd });
			if (route.notice) process.stderr.write(`${route.notice}\n`);
			if (route.merged) {
				// A merged read waits on both servers, so each gets a shorter deadline and retry than one server would.
				servers = new Servers(options.servers, { transport: options.transport, download: options.download, ...mergedClientLimits() });
				merged = true;
			}
			// A looped drain or reconcile writes and may launch, so it keeps the default limits.
			if (route.looped) looped = true;
			client = servers.client(route.label ?? servers.defaultLabel());
			// Built only when a guarded command reads the lock, so an unused home token is never read.
			const named = servers;
			readNight = named.home ? async () => (await named.client("home").night()).lock?.until ?? null : null;
		} else {
			if (options.flags.server !== undefined) {
				throw new UsageError("--server needs a servers file naming a home and a team server (see 'ob help environment', OB_SERVERS_FILE)");
			}
			const single = new ApiClient({
				base,
				token: options.token ?? resolveApiToken(),
				transport: options.transport,
				download: options.download,
			});
			client = single;
			readNight = async () => (await single.night()).lock?.until ?? null;
		}
	} catch (err) {
		process.stderr.write(`error: ${(err as Error).message}\n`);
		return err instanceof UsageError ? 2 : 1;
	}

	const ctx: ApiCtx = {
		client,
		servers,
		merged,
		looped,
		mode,
		flags,
		args,
		cwd,
		git: options.git ?? defaultGit,
		googleAuth: options.googleAuth,
		deploySsh: options.deploySsh,
		deployShaCheck: options.deployShaCheck,
		cloudflareFetch: options.cloudflareFetch,
		hostJobWait: options.hostJobWait,
	};
	try {
		// The good-night lock: a guarded command reads `GET /night` first. A failed read warns and the command runs.
		if (readNight) await refuseAtNight(command, args, readNight, warn);
		await handler(ctx);
		// A project added, renamed or removed changes which server lists it.
		if (command === "project") servers?.dropProjectCache();
		const code = ctx.exit ?? 0;
		// The same guarantee the local path gives (149): a `--json` invocation either prints parseable JSON
		// or exits non-zero with a reason, never both silent and successful.
		if (mode === "json" && code === 0 && printedBytes() === 0) {
			process.stderr.write(`error: '${command}' produced no --json output (this is a bug in ob, not in the caller)\n`);
			return 1;
		}
		return code;
	} catch (err) {
		process.stderr.write(`error: ${(err as Error).message}\n`);
		if (err instanceof UsageError) return 2;
		return 1;
	}
}
