














import { OB_API_LOCAL_ONLY } from "./contract.ts";

/**
 * Commands served by an endpoint.
 *
 * Every entry here is a command whose DATA lives in Postgres and whose handler serves it over HTTP; a
 * command that also has a machine-local half keeps that half local inside its handler.
 */
export const API_ROUTED_COMMANDS: ReadonlySet<string> = new Set([

	"backup",
	"db",
	"cert",
	"next",
	"list",
	"show",
	"add",
	"link",
	"edit",
	"rm",
	"today",
	"order",
	"focus",
	"close",
	"reopen",
	"start",
	"ready",
	"block",
	"unblock",
	"state",
	"note",
	"tag",
	"untag",

	"tags",
	"signin",
	"whoami",
	"signout",
	"review-intake",
	"release",
	"search",
	"status",
	"agent",
	"agents",

	"inflight",
	"lease",

	"ports",



	"secret",
	"creds",

	"env",

	"cloudflare",



	"config",



	"issue",


	"triage",





	"spinoff",

	"project",

	"wiki",
	"brief",
	"log",
	"jobs",
	"alerts",
	"decision",
	"staff",
	"capability",

	"doc",
	"plan",
	"learning",
	"memory",
	"roadmap",

	"standup",

	"person",
	"whois",


	"tournament",


	"ci",
	"github",

	"overnight",
	"review-miss",

	"machine",

	"schedule",

	"night",

	"flake",

	"review",
	"cursor",
	"test-user",
	"sync",



	"deploy",



	"t3",


	"role",

	"send",
	"inbox",
]);

export function isApiRouted(command: string): boolean {
	return API_ROUTED_COMMANDS.has(command);
}

/** Where a LOCAL_ONLY refusal points the caller. */
export type LocalOnlyWhere = "this-machine" | "api-host" | "unported";

export interface LocalOnlyCommand {
	/**
	 * "run": the command is about this machine AND touches no tracker data, so it runs here unchanged.
	 * "refuse": it is about this machine and ALSO needs the data, which an API client cannot give it.
	 */
	readonly disposition: "run" | "refuse";
	/** Why it belongs to this machine, in the words the refusal prints. */
	readonly reason: string;
	/**
	 * Where the refusal sends the caller. Default `this-machine` (416): name THIS machine, not
	 * "run it on the API host", unless the job is truly host-only (`api-host`) or the store path
	 * is not ported (`unported`).
	 */
	readonly where?: LocalOnlyWhere;
}

function local(
	reason: string,
	where: LocalOnlyWhere = "this-machine",
	disposition: "run" | "refuse" = "refuse",
): LocalOnlyCommand {
	return { disposition, reason, where };
}

/**
 * Every command that is not API-routed. 416 killed the unrouted third class: a HANDLER lives here
 * or in API_ROUTED_COMMANDS. `web` was on the server's local-only list already; it is
 * listed here now so a client refuses it BY NAME instead of falling through to unroutedRefusal.
 */
export const LOCAL_ONLY_COMMANDS: ReadonlyMap<string, LocalOnlyCommand> = new Map<string, LocalOnlyCommand>([
	["daemon", local(OB_API_LOCAL_ONLY.daemon!, "this-machine", "run")],
	["web", local(OB_API_LOCAL_ONLY.web!, "api-host")],
	["vision", local(OB_API_LOCAL_ONLY.vision!, "this-machine", "run")],
	["models", local(OB_API_LOCAL_ONLY.models!, "this-machine", "run")],
	["usage", local(OB_API_LOCAL_ONLY.usage!, "this-machine", "run")],
	["skills", local(OB_API_LOCAL_ONLY.skills!, "this-machine", "run")],
	["gate", local(OB_API_LOCAL_ONLY.gate!, "this-machine", "run")],
	["api-token", local(OB_API_LOCAL_ONLY["api-token"]!, "this-machine", "run")],
	["project-move", local(OB_API_LOCAL_ONLY["project-move"]!, "api-host")],
]);

export function localOnly(command: string): LocalOnlyCommand | null {
	return LOCAL_ONLY_COMMANDS.get(command) ?? null;
}

/** The refusal for a LOCAL_ONLY command that also needs the tracker's data (D3). */
export function localOnlyRefusal(command: string, reason: string, where: LocalOnlyWhere = "this-machine"): string {
	if (where === "unported") {
		return [
			`'ob ${command}' is a LOCAL command and the ob API does not serve it: ${reason}.`,
			`  store path not ported (337). An API client opens no database (map decision D2), and a lying`,
			`  endpoint that cannot run this on Postgres is worse than a refusal.`,
			`  there is no endpoint.`,
		].join("\n");
	}
	if (where === "api-host") {
		return [
			`'ob ${command}' is a LOCAL command and the ob API does not serve it: ${reason}, and it reads and writes the tracker.`,
			`  ob reaches the tracker's data over the API only (map decision D2, no direct database), so this command cannot be`,
			`  completed on this machine -- and it refuses here rather than doing half of its work and failing partway.`,
			`  run it on the machine that has both the checkouts and the database: the API host.`,
		].join("\n");
	}
	return [
		`'ob ${command}' is a LOCAL command and the ob API does not serve it: ${reason}.`,
		`  it belongs on THIS machine. There is no endpoint.`,
		`  run it here (unset OMNISLASH_API), not on the API host.`,
	].join("\n");
}

/** The refusal for a command with no endpoint yet. Safety net: a known HANDLER must never reach this. */
export function unroutedRefusal(command: string, base: string): string {
	return [
		`'ob ${command}' is not routed through the ob API yet (ob 353 ported the working loop: ${[...API_ROUTED_COMMANDS].join(", ")}).`,
		`  this machine is an API client (${base}) and has no direct database path, so the command refuses rather than`,
		`  answering from a database that is not the one the API serves.`,
		`  this is a bug in ob's routing (416): every HANDLER belongs in API_ROUTED_COMMANDS or LOCAL_ONLY_COMMANDS.`,
	].join("\n");
}

/** The refusal when a LOCAL_ONLY "run" command reaches for the tracker's data after all. */
export function localStoreRefusal(command: string, what: string): string {
	return [
		`'ob ${command}' runs locally on an API client, but it reached the tracker's data (${what}).`,
		`  an API client opens no database at all (map decision D2), so there is nothing behind that read.`,
		`  this is a bug in ob's routing, not in the caller: the command belongs in API_ROUTED_COMMANDS or its data half`,
		`  belongs behind an endpoint.`,
	].join("\n");
}
