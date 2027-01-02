





























import { AppError } from "../errors.ts";
import { resolvePgUrl, STORE_ENV } from "./store.ts";

/** The artifact suffix. A restore reads the format off the name. */
export const ARTIFACT_SUFFIX = ".dump";

/**
 * The pg_dump argv. It carries NO connection information -- see the module header. `--no-password` is
 * not a convenience: this runs from a launchd/systemd timer with no terminal, and without it a missing
 * password makes pg_dump block on a prompt forever instead of failing the job. Pure.
 */
export function pgDumpArgv(dest: string): string[] {
	return ["pg_dump", "--format=custom", "--compress=9", "--no-password", `--file=${dest}`];
}

/**
 * The table-of-contents read that proves a dump is RESTORABLE. Cheap, and it catches a truncated or
 * corrupt file on the night it happens rather than on the night it is needed -- the same check
 * pg-dump.sh runs on the server, for the same reason. Pure.
 */
export function pgRestoreListArgv(dest: string): string[] {
	return ["pg_restore", "--list", dest];
}

/** The libpq environment carrying the connection. Pure, so the parsing is tested without a server. */
export function pgDumpEnv(url: string): Record<string, string> {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new AppError(
			`the Postgres connection url is not a url: pg_dump needs host, database and user, and this cannot be parsed`,
		);
	}
	const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
	if (!database) {
		throw new AppError(`the Postgres connection url names no database, so there is nothing for pg_dump to dump`);
	}
	const env: Record<string, string> = { PGDATABASE: database };
	if (parsed.hostname) env.PGHOST = decodeURIComponent(parsed.hostname);
	if (parsed.port) env.PGPORT = parsed.port;
	if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
	if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);


	const socket = parsed.searchParams.get("host");
	if (socket) env.PGHOST = socket;
	return env;
}

/** How a human restores this artifact, printed beside it so the answer is not a year of archaeology. */
export function restoreHint(artifact: string): string {
	return `restore with: pg_restore --clean --if-exists --dbname omnislash ${artifact}  (or --table <name> for one table)`;
}

/** What a capture WOULD do, for `--dry-run`. The password is NEVER printed, here or anywhere. */
export function describeCapture(dest: string, url?: string): string {
	const env = pgDumpEnv(url ?? resolvePgUrl());
	return `${pgDumpArgv(dest).join(" ")}  (PGHOST=${env.PGHOST ?? "(default)"} PGDATABASE=${env.PGDATABASE} PGUSER=${env.PGUSER ?? "(default)"})`;
}

export interface CaptureRun {
	ok: boolean;
	stderr: string;
}

type CaptureSpawn = (cmd: string[], env: Record<string, string>) => CaptureRun;

export interface CaptureRequest {
	/** Where the artifact is written. */
	dest: string;
	/** The connection url, defaulting to resolvePgUrl(). */
	url?: string;
	/** Injectable so a test can assert the argv and the env without a server. */
	spawn?: CaptureSpawn;
	/** Skip the pg_restore --list verification (it needs the file the dump just wrote). */
	verify?: boolean;
}

function spawnLocal(cmd: string[], env: Record<string, string>): CaptureRun {
	const proc = Bun.spawnSync(cmd, { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
	return { ok: proc.exitCode === 0, stderr: new TextDecoder().decode(proc.stderr).trim() };
}

/**
 * Take the copy. The one place a capture is performed, so `ob backup` and `ob db snapshot` cannot end up
 * disagreeing about what they copied or how it is restored.
 *
 * A failure THROWS rather than returning false, and the message says outright that there is no backup.
 * The whole class of bug this module exists for is a backup command that reports success having copied
 * nothing worth having, so the one thing it may never do is fail quietly.
 */
export function capture(req: CaptureRequest): void {
	const env = pgDumpEnv(req.url ?? resolvePgUrl());
	const spawn = req.spawn ?? spawnLocal;
	const dumped = spawn(pgDumpArgv(req.dest), env);
	if (!dumped.ok) {
		throw new AppError(
			[
				`pg_dump failed, so there is NO backup: ${dumped.stderr || "no output"}`,
				`  check that pg_dump is on PATH and that ${env.PGUSER ?? "the configured user"} can reach ${env.PGHOST ?? "the configured host"}/${env.PGDATABASE}.`,
				`  the connection comes from ${STORE_ENV}'s url (OMNISLASH_PG_URL or ~/.omnislash_pg_url).`,
			].join("\n"),
		);
	}
	if (req.verify === false) return;
	const listed = spawn(pgRestoreListArgv(req.dest), env);
	if (!listed.ok) {
		throw new AppError(
			[
				`${req.dest} is not readable by pg_restore, so it is NOT a backup: ${listed.stderr || "no output"}`,
				`  the file is kept for inspection rather than deleted, but do not count it as a copy of anything.`,
			].join("\n"),
		);
	}
}
