




import type { Database } from "bun:sqlite";
import { AppError } from "../errors.ts";
import { SQLITE_ESCAPE_HATCH, STORE_ENV } from "./store-kind.ts";









































export const POSTGRES_SERVABLE_COMMANDS: ReadonlySet<string> = new Set([
	"next",
	"show",
	"list",
	"today",
	"order",
	"focus",
	"project",
	"config",
	"add",
	"start",
	"ready",
	"block",
	"unblock",
	"close",
	"reopen",

	"lease",
	"agent",
	"agents",

	"ports",

	"wiki",

	"usage",

	"skills",

	"ci",
	"github",




	"note",
	"tag",
	"untag",
	"link",





	"search",





	"log",



























	"spinoff",
























	"status",
	"report",
	"metrics",














	"daemon",
	"jobs",













	"backup",
	"db",






	"edit",
	"rm",
	"state",
	"triage",







	"brief",








	"decision",
	"staff",
	"capability",


	"doc",
	"plan",
	"learning",



	"memory",
	"roadmap",

















	"gmail",
	"cal",
	"agenda",
	"secret",
	"creds",
	"env",
	"whatsapp",































	"web",









	"alerts",


	"person",
	"whois",

	"release",

	"overnight",
	"review-miss",

	"machine",

	"schedule",

	"night",

	"flake",
	"review",
	"audit",
	"cursor",
	"test-user",
	"sync",



	"deploy",




	"cert",




	"cloudflare",
]);

/** Is this command's every path ported to the store seam (337)? */
export function isPostgresServable(command: string): boolean {
	return POSTGRES_SERVABLE_COMMANDS.has(command);
}

/**
 * A stand-in for the raw bun:sqlite handle in postgres mode, which THROWS on any use (337).
 *
 * `Ctx.db` is typed `Database` and a hundred unported call sites still reach for it, so a ported command
 * running against Postgres has to be handed something. Handing it a real handle would reopen the file
 * this whole guard exists to keep shut, and handing it an in-memory database would be worse still: the
 * write would succeed, against a database that vanishes at exit. So it is handed this, which cannot be
 * used by accident and says exactly what happened when it is.
 *
 * `close` is the one allowed operation, because cli.ts closes the handle in a finally it must not fail.
 */
export function unusableSqliteHandle(what: string): Database {
	const refuse = (prop: string): never => {
		throw new AppError(
			[
				`${what} reached the SQLite handle while ${STORE_ENV}=postgres (it used db.${prop}).`,
				`  that path is not ported to the store seam yet (ob 337), and opening the file would mean TWO LIVE STORES.`,
				`  to run it now: ${SQLITE_ESCAPE_HATCH} -- the sqlite path still exists, and is frozen at the cutover.`,
			].join("\n"),
		);
	};
	return new Proxy(
		{},
		{
			get(_t, prop) {
				if (prop === "close") return () => {};
				if (prop === "inTransaction") return false;
				if (prop === Symbol.toStringTag) return "UnusableSqliteHandle";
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

/**
 * The refusal for a replica-served read under OMNISLASH_STORE=postgres (337).
 *
 * `ob` on a client machine answers allowlisted reads from a local SQLite REPLICA of the server's SQLite
 * database, refreshed over ssh. That replica has no Postgres form, and openDb's guard cannot see it --
 * the replica opens its own handle by its own path. So a client that had been switched to postgres would
 * have carried on answering `ob next` from a copy of the engine the cutover had just left, correctly
 * shaped and quietly out of date. Refusing is the same rule as everywhere else in 337, with the same way
 * back.
 */
export function replicaUnderPostgresMessage(what: string, host: string | null): string {
	return [
		`${STORE_ENV}=postgres, but ${what} would be answered from the local SQLite replica${host ? ` of ${host}` : ""}.`,
		`  refusing: the replica is a copy of the SQLITE database, so it would answer from the engine the cutover left, with no error anywhere.`,
		`  to run this command now: ${SQLITE_ESCAPE_HATCH} (the replica's own engine, complete but frozen), or run it on the server itself.`,
	].join("\n");
}
