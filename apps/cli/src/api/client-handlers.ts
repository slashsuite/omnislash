import { isIntakeCommand, isRequestRef } from "../request-ref.ts";
import { editIntakeCommand, intakeCommand, personCommand } from "../person-command.ts";
// ob 353: the working loop, run against ob 352's API instead of against a database.
//
// Each handler here is the CLIENT half of a command whose data half is an endpoint. It parses the argv it
// was given, resolves the facts that are about THIS MACHINE (the cwd's git remote, the checkout's branch),
// makes ONE typed call, and renders the answer with the same pure renderer the local command uses.
//
// (The server's handlers live in `handlers.ts` beside this. Same directory, opposite ends of one wire.)
//
// A flag whose meaning has no endpoint behind it REFUSES BY NAME rather than being dropped: `ob add
// --issue` needs the server's GitHub credential path, `ob tag --repo` also edits the project, `--dry-run`
// previews a mirror the server does not offer. Silently ignoring any of those would be the ob 237 failure
// in miniature -- a command that ran, exited 0, and did not do what it said.
//
// There is no database here and no fallback to one. An unreachable API is an error (map decision D2).
import { runStaff } from "../commands/staff.ts";
import { runCapability } from "../commands/capability.ts";
import { apiConfigIo } from "../model-routes-io.ts";
import { stageIn } from "../stage.ts";
import { teamHomeOf } from "../team-home.ts";
import { checkoutOf, runRole, runTeam, t3SubcommandReads, type TeamBackend } from "../commands/t3-team.ts";
import { AppError, UsageError } from "../errors.ts";
import { emitId, print, printRaw, renderItems, warn, type Mode } from "../output.ts";
import { handleMemory } from "../memory.ts";
import type { Flags } from "../ctx.ts";
import { parsePriority, priorityName, PRIORITY_OPTIONS } from "../priority.ts";
import { criticalOnlyNext } from "../usage-gate.ts";
import { orderMoveFromFlags } from "../commands/focus.ts";
import { VALID_TYPES } from "../status.ts";
import { triageBanner } from "../commands/triage.ts";
import { runWiki, type WikiCtx } from "../commands/wiki.ts";
import { mirrorDriftWarning, renderIssueSync } from "../commands/state.ts";
import { renderStatusReport, statusJson, attachNightLock, attachT3Threads, type StatusReport } from "../commands/status.ts";
import { apiT3RowSource } from "../t3/read.ts";
import { titleSyncWarning } from "../t3/dispatch.ts";
import { agentNoteText } from "../../../../platform/cli-coord/src/spinoff-state-reason.ts";
import { failedChecks, renderCredentialChecks, renderCredentialInventory } from "../commands/creds.ts";
import { renderSecretList } from "../commands/secret.ts";
import { runEnv, type EnvBackend } from "../commands/env.ts";
import type { GoogleAuthDeps } from "../../../../platform/cli-sources/src/commands/google.ts";
import { parseProjectLabel, parseProjectPatch, projectRepoPrivate, renderProjectList, visibleProjects } from "../commands/admin.ts";
import { PROJECT_STATUS_ALIASES } from "../project-status.ts";
import { briefQuiet, renderBrief, type AnyBrief } from "../commands/brief.ts";
import { isJournalType, JOURNAL_TYPES, renderJournalCapture, renderJournalList } from "../commands/log.ts";
import { MACHINE_USAGE, machineAuditOptions, printMachineAudit } from "../commands/machine.ts";
import {
	DEPLOY_RESULTS,
	DEPLOY_SHA_RE,
	defaultLiveDeploySsh,
	deploySshHost,
	deployTarget,
	renderDeploys,
	renderSmokeRecorded,
	smokeInputFromFlags,
	runLiveDeploy,
} from "../commands/deploy.ts";
import { renderAlertDigest, renderAlerts } from "../commands/alerts.ts";
import { renderDecisionList } from "../commands/decision.ts";
import { assertGenericCreate } from "../items.ts";
import { cmdPlan } from "../commands/plan.ts";
import { bodyFromFlags, DOC_USAGE, emitDoc, emitDocHistory, emitDocList, emitDocWritten, parseExpectVersion, pickVersion } from "../commands/doc.ts";
import { renderLearningList } from "../commands/learning.ts";
import { renderRoadmapList } from "../commands/roadmap.ts";
import { effectiveText } from "../commands/standup.ts";
import {
	personDisplay,
	personFieldsFromFlags,
	redactPerson,
	renderPersonList,
	renderPersonShow,
} from "../commands/person.ts";
import { CREDENTIAL_NAMES } from "../credentials.ts";
import { inferProjectSpec, originRepo } from "../project.ts";
import {
	computeDrift,
	landedIn,
	parseIssueArg,
	readRepoState,
	sameRepo,
	ticketRefMention,
	type CheckedRef,
	type LandedStoreFacts,
	type LinkedItem,
} from "../tracker-link.ts";
import { keyProblem } from "../refs.ts";
import {
	addReads,
	editReads,
	INFER_PROJECT_ERROR,
	refuseUnreadFlags,
	VALID_RELS,
} from "../commands/capture.ts";
import { renderDrift, renderLanded, renderReconcile, resolveTrackerCheckout, rivalRefNote } from "../commands/issue.ts";
import { AGENT_STATUSES, DEFAULT_AGENT_TTL_S, agentStateLabel, formatAgentsReset, parseAgentStatus } from "../../../../platform/cli-coord/src/agent.ts";
import {
	DEFAULT_LEASE_TTL_S,
	formatReacquiredLeases,
	formatLostLease,
	formatNotHeld,
	LeaseExpiredError,
	leaseHolderId,
	normalizeLeaseResource,
	waitUntilAcquired,
	LeaseWaitSignalled,
} from "../../../../platform/cli-coord/src/lease.ts";
import { planLeaseRun, runUnderLease } from "../../../../platform/cli-coord/src/lease-run.ts";
import { composeInflight, emitInflight, findInflightProject } from "../../../../platform/cli-coord/src/inflight.ts";
import { leaseWaitTitle } from "../../../../platform/cli-coord/src/lease-wait-title.ts";
import { ApiError, usageOn400, type ApiClient } from "./client.ts";
import { apiBackup, apiCert, apiDb, apiJobs, type HostJobWait } from "./host-job-client.ts";
import { KNOWN_SECRETS } from "../secrets.ts";
import { DEFAULTS } from "../settings.ts";
import { runCloudflare } from "../cloudflare.ts";
import { outcomeFrom, renderItemDetail } from "./render.ts";
import { apiAgentRegistry, apiBuildReads, apiHandoffTarget, apiSpinoff, launchConfig } from "./spinoff-client.ts";
import { type AgentRequest, type CreateItemRequest, type DeployRunResponse, type ItemsQuery, type ObApiStateAction } from "./contract.ts";
// 1120: `ob t3` is SPLIT. A team's thread is opened HERE (this machine runs T3) and its registry row (the
// thread id that makes the command idempotent) goes over the API (OB-2255).
import { checkoutRootOf, dropQueuedReadyNotes, ownCloseLine, retiredCloseLine, closeTargets, splitOwnRows, renderLandReplyOutcome, renderSettleOutcome, renderStaleNoteOutcome, replyLandedToBuilders, settleThreadWithRetry, t3Seam, unjoinedSettleLine, worktreeRepoOf, type T3Seam } from "../t3/dispatch.ts";
import { isReadyableStatus, landCommitFor, mergedPrUrlFor, parseJsonMap, resolveRepoIn, rowRepoPathIn, type SpinoffRow } from "../../../../platform/cli-coord/src/commands/spinoff.ts";
import { readRowTokens, type TokenUsage } from "../../../../platform/cli-coord/src/spinoff-tokens.ts";
import { itemDispatchRefs, unresolvedRefWarning } from "../../../../platform/cli-coord/src/spinoff-item.ts";
import { homedir } from "node:os";
import type { Ctx } from "../ctx.ts";
import { machineIo, runPorts, type PortsIo } from "../ports.ts";
import { runReview } from "../commands/review.ts";
import { runTournament, type TournamentBackend } from "../commands/tournament.ts";
import { runCi, runGithub, type CiBackend, type CiCtx } from "../commands/ci.ts";
import { runOvernight, type OvernightBackend } from "../commands/overnight.ts";
import { runNight, type NightBackend, type NightCtx } from "../commands/night.ts";
import { runFlake, type FlakeBackend } from "../commands/flake.ts";
import { nightLine, nightLockForLine, type NightRead } from "../night.ts";
import type { Servers } from "./servers.ts";
import { mergedInflight, mergedNext, mergedStatus } from "./merged-reads.ts";
import { runProjectIntake } from "../commands/project-intake.ts";
import { runRelease } from "../commands/release.ts";
import { runTags } from "../commands/tags.ts";

export interface ApiCtx {
	client: ApiClient;
	/**
	 * Both servers, with their labels, when servers.jsonc names a home and a team server (servers.ts picked `client`
	 * from them). Undefined with one server, where `client` is home.
	 */
	servers?: Servers | undefined;
	/** True when `next`, `status` or `inflight` reads both servers and shows them together (merged-reads.ts). */
	merged?: boolean | undefined;
	/** True when `spinoff drain` or `reconcile` runs its pass on home and then on team (spinoff-client.ts). */
	looped?: boolean | undefined;
	mode: Mode;
	flags: Flags;
	args: string[];
	/** A non-zero exit WITHOUT the error path's stderr shape, exactly as Ctx.exit means locally. */
	exit?: number;
	/** The cwd every machine-fact is read relative to. Injected so a test never depends on where it ran. */
	cwd: string;
	/** git branch/worktree for `ob agent register`. Injected for the same reason. */
	git: (cwd: string) => { branch?: string | undefined; worktree?: string | undefined };
	/** 420: google-auth seams (loopback / exchange / openUrl). Tests inject; production uses the real ones. */
	googleAuth?: GoogleAuthDeps | undefined;
	/** ob 636: ssh seam for `ob deploy run`. Tests inject; production omits. */
	deploySsh?: ((argv: readonly string[]) => { code: number }) | undefined;
	/** ob 1756: the fetch `ob cloudflare` uses. Tests inject; production omits (global fetch). */
	cloudflareFetch?: typeof fetch | undefined;
	/** OB-1808: how a client waits on a host job. Tests inject; production uses the real clock. */
	hostJobWait?: HostJobWait | undefined;
}

/**
 * The home server's client: the night lock and the learning items are the user's own and live there whichever
 * server the command went to. Null when servers.jsonc names only a team server.
 */
function homeClient(ctx: ApiCtx): ApiClient | null {
	if (!ctx.servers) return ctx.client;
	return ctx.servers.home ? ctx.servers.client("home") : null;
}

/** The night lock from home, or none when there is no home server to hold one. */
function homeNight(ctx: ApiCtx): Promise<NightRead> {
	const home = homeClient(ctx);
	return home ? home.night() : Promise.resolve({ lock: null, recorded: false });
}

function str(flags: Flags, key: string): string | undefined {
	const v = (flags as unknown as Record<string, unknown>)[key];
	return typeof v === "string" ? v : undefined;
}

function requireId(ctx: ApiCtx, command: string): string {
	const id = ctx.args[0];
	if (!id) throw new UsageError(`${command} requires an <id>`);
	return id;
}

/**
 * A flag this client cannot honour over the API. It REFUSES rather than dropping it: the command did not
 * do what the flag said, and the caller has to be told that before the write, not after.
 */
function unsupported(what: string, why: string): never {
	throw new UsageError(
		[
			`${what} is not available through the ob API: ${why}.`,
			`  refusing rather than running the command without it, which would exit 0 having done something else.`,
			`  run it on the API host, where ob reaches the store directly.`,
		].join("\n"),
	);
}

// --- reads -------------------------------------------------------------------------------------------

async function apiNext(ctx: ApiCtx): Promise<void> {
	if (ctx.merged) return mergedNext(ctx);
	const project = ctx.flags.repo ?? ctx.flags.project;
	// The query string drops an empty value, which would print every project's queue; the local command errors.
	if (project === "") throw new AppError("no project '' (see: ob project list)");
	const res = await ctx.client.next(project);
	// OS-108: the usage cache is on THIS machine (the T3 desktop), not the API host, so the line is applied here.
	const items = criticalOnlyNext(res.items, ctx.mode);
	if (ctx.mode === "human" || ctx.mode === "table") {
		const lock = await nightLockForLine(() => homeNight(ctx));
		if (lock) print(nightLine(lock));
		const banner = triageBanner(res.triage_count);
		if (banner) print(banner);
	}
	print(renderItems(items, ctx.mode));
}

async function apiList(ctx: ApiCtx): Promise<void> {
	const { flags } = ctx;
	if (flags.priority && parsePriority(flags.priority) === null) {
		throw new UsageError(`invalid --priority '${flags.priority}' (expected: ${PRIORITY_OPTIONS})`);
	}
	let limit: number | undefined;
	if (flags.limit) {
		limit = Number(flags.limit);
		if (!Number.isInteger(limit) || limit < 0) throw new UsageError(`invalid --limit '${flags.limit}'`);
	}
	const by = flags.by;
	if (by !== undefined && by !== "priority" && by !== "created" && by !== "updated") {
		throw new UsageError(`invalid --by '${by}' (expected: priority, created, updated)`);
	}
	const query: ItemsQuery = {
		open: flags.open,
		decisions: flags.decisions,
		status: flags.status,
		type: flags.type,
		project: flags.repo ?? flags.project,
		team: flags.team,
		kind: flags.kind,
		tag: flags.tag ? flags.tag[flags.tag.length - 1] : undefined,
		since: flags.since,
		updated_after: flags["updated-after"],
		priority: flags.priority,
		by,
		limit,
	};
	const res = await ctx.client.items(query);
	print(renderItems(res.items, ctx.mode));
}

async function apiShow(ctx: ApiCtx): Promise<void> {
	const id = requireId(ctx, "show");
	const res = await ctx.client.item(id);
	print(renderItemDetail(res.item, ctx.mode));
}

async function apiSearch(ctx: ApiCtx): Promise<void> {
	const q = ctx.args.join(" ").trim();
	if (q.length === 0) throw new UsageError("search requires a <query>");
	const res = await ctx.client.search(q);
	print(renderItems(res.items, ctx.mode));
}

async function apiStatus(ctx: ApiCtx): Promise<void> {
	if (ctx.merged) return mergedStatus(ctx);
	const res = await ctx.client.status();
	// The enrichment (the triage count, journal handles -> names) is built from reads
	// the endpoint does not carry yet, so the renderer degrades VISIBLY rather
	// than acquiring a wrong value. Every field it needs is optional for exactly this reason.
	const report = res.status as StatusReport;
	// 1124: T3 lives on THIS machine, not on the API host, so its thread block is read here -- from the
	// same rows the endpoint served (the client's own spinoff/agent reads) plus the local T3 server.
	await attachT3Threads(report, apiT3RowSource(ctx.client));
	await attachNightLock(report, () => homeNight(ctx));
	print(ctx.mode === "json" ? statusJson(report) : renderStatusReport(report));
}

// --- writes ------------------------------------------------------------------------------------------

async function apiAdd(ctx: ApiCtx): Promise<void> {
	const type = ctx.flags.type ?? "task";
	assertGenericCreate(type);
	// --kind is part of the store-side project resolution; POST /items does not carry it. Refuse it with the
	// reason (the house form for a flag with no endpoint), not as an unknown flag, because HELP lists it.
	if (ctx.flags.kind !== undefined) {
		unsupported(
			"'ob add --kind'",
			"the project's kind is resolved on the store side and POST /items does not carry it, so the item would be created without the kind you asked for",
		);
	}
	refuseUnreadFlags("ob add", ctx.flags, addReads(ctx.flags, type, "api"));
	const title = ctx.args[0];
	if (!title) throw new UsageError("add requires a <title>");
	// The file is read HERE, on this machine, before the wire: the server cannot see the caller's path.
	const text = bodyFromFlags(ctx.flags);
	if (!VALID_TYPES.includes(type)) {
		throw new UsageError(`invalid --type '${type}' (supported: ${VALID_TYPES.join(", ")})`);
	}
	if (ctx.flags.priority && parsePriority(ctx.flags.priority) === null) {
		throw new UsageError(`invalid --priority '${ctx.flags.priority}' (expected: ${PRIORITY_OPTIONS})`);
	}
	// 389: --issue creates the GitHub issue ON the API host (the credential lives there).
	// --link <url> is the ref-row URL, served on the same POST.
	if (type === "roadmap" || type === "decision" || type === "learning") {
		unsupported(
			`'ob add --type ${type}'`,
			"its detail row (the roadmap/decision/learning fields) is not part of POST /items yet, and creating the item without it would lose what you typed",
		);
	}
	const triage = !!ctx.flags.triage;
	// 243: infer from THIS machine's cwd before the wire. The API host's cwd is /opt/omnislash
	// (or the ob user's home), so inference there always fails or guesses the wrong project.
	// An explicit --project/--repo is already machine-independent and passes through untouched.
	const explicit = ctx.flags.repo ?? ctx.flags.project ?? null;
	let project = explicit;
	if (!project) {
		const spec = inferProjectSpec(ctx.cwd);
		if (!spec) throw new UsageError(INFER_PROJECT_ERROR);
		project = spec.name;
	}
	const body: CreateItemRequest = {
		type,
		title,
		body: text ?? null,
		project,
		priority: ctx.flags.priority ?? null,
		tags: ctx.flags.tag,
		triage,
		// A fact about the cwd, which the server cannot see.
		origin_repo: triage ? (ctx.flags.from ?? originRepo(ctx.cwd)) : null,
		issue: ctx.flags.issue === true,
		map: ctx.flags.map ?? null,
		exec: ctx.flags.exec ?? null,
		link_url: ctx.flags.issue ? null : (ctx.flags.link ?? null),
	};
	const res = await usageOn400(ctx.client.createItem(body));
	if (res.issue) {
		const ref = res.item?.ref ?? null;
		if (ctx.mode === "json") print(JSON.stringify({ id: res.id, ...(ref ? { ref } : {}), issue: res.issue.number, url: res.issue.url }));
		else if (ctx.mode === "quiet") print(ref ?? res.id);
		else print(`${ref ?? res.id}  → issue #${res.issue.number} ${res.issue.url}`);
		return;
	}
	emitId(ctx, res.id, res.item?.ref);
}

async function apiLink(ctx: ApiCtx): Promise<void> {
	const [from, rel, to] = ctx.args;
	if (!from || !rel || !to) throw new UsageError("link requires <id> <rel> <other-id>");
	if (!VALID_RELS.includes(rel)) {
		throw new UsageError(`invalid rel '${rel}' (expected: ${VALID_RELS.join(", ")})`);
	}
	const res = await ctx.client.itemLink(from, { rel, to });
	emitId(ctx, res.id, res.ref);
}

async function apiEdit(ctx: ApiCtx): Promise<void> {
	refuseUnreadFlags("ob edit", ctx.flags, editReads(ctx.flags, "api"));
	const id = requireId(ctx, "edit");
	if (ctx.flags.priority && parsePriority(ctx.flags.priority) === null) {
		throw new UsageError(`invalid --priority '${ctx.flags.priority}' (expected: ${PRIORITY_OPTIONS})`);
	}
	const text = bodyFromFlags(ctx.flags);
	const res = await ctx.client.editItem(id, {
		title: ctx.flags.title,
		body: text,
		priority: ctx.flags.priority,
		project: ctx.flags.repo ?? ctx.flags.project,
		note: ctx.flags.note,
		actor: ctx.flags.holder,
	});
	emitId(ctx, res.id, res.ref);
}

async function apiRm(ctx: ApiCtx): Promise<void> {
	const id = requireId(ctx, "rm");
	const res = await ctx.client.deleteItem(id);
	emitId(ctx, res.id, res.ref);
}

async function apiToday(ctx: ApiCtx): Promise<void> {
	const id = ctx.args[0];
	if (ctx.flags.clear && !id) {
		await ctx.client.today({ clear: true });
		print("cleared today");
		return;
	}
	if (!id) throw new UsageError("today requires an <id> (or --clear)");
	if (ctx.flags.clear) {
		const res = await ctx.client.today({ id, clear: true });
		emitId(ctx, res.id ?? id, res.ref);
		return;
	}
	let rank: number | undefined;
	if (ctx.flags.rank !== undefined) {
		const n = Number(ctx.flags.rank);
		if (!Number.isInteger(n)) throw new UsageError(`invalid --rank '${ctx.flags.rank}'`);
		rank = n;
	}
	const res = await ctx.client.today({ id, rank });
	emitId(ctx, res.id ?? id, res.ref);
}

async function apiOrder(ctx: ApiCtx): Promise<void> {
	const id = requireId(ctx, "order");
	const move = orderMoveFromFlags(ctx.flags);
	const res = await ctx.client.order(id, {
		top: "top" in move ? true : undefined,
		priority: "top" in move && move.priority !== undefined ? priorityName(move.priority) : undefined,
		before: "before" in move ? move.before : undefined,
		after: "after" in move ? move.after : undefined,
		note: ctx.flags.note,
		actor: ctx.flags.holder,
	});
	const ref = res.item.ref ?? res.item.id;
	if (ctx.mode === "json") {
		print(JSON.stringify({ id: res.item.id, ...(res.item.ref ? { ref: res.item.ref } : {}), ...res.order }));
	} else if (ctx.mode === "quiet") print(ref);
	else print(`${ref}  queue rank ${res.order.rank} in ${res.order.priority}${res.order.priority_changed ? " (priority changed)" : ""}`);
}

async function apiFocus(ctx: ApiCtx): Promise<void> {
	if (ctx.flags.clear) {
		await ctx.client.focusSet({ clear: true });
		if (ctx.mode === "json") print(JSON.stringify({ focus_project: null, cleared: true }));
		else print("cleared focus");
		return;
	}
	const name = ctx.args[0];
	if (!name) {
		const res = await ctx.client.focus();
		if (ctx.mode === "json") print(JSON.stringify({ focus_project: res.focus_project ?? null }));
		else print(res.focus_project ?? "");
		return;
	}
	const res = await ctx.client.focusSet({ project: name });
	if (ctx.mode === "json") print(JSON.stringify({ focus_project: res.focus_project }));
	else print(res.focus_project ?? "");
}

async function apiNote(ctx: ApiCtx): Promise<void> {
	const id = ctx.args[0];
	const text = ctx.args.slice(1).join(" ");
	if (!id || text.length === 0) throw new UsageError("note requires <id> <text>");
	const res = await ctx.client.note(id, { text });
	emitId(ctx, res.id, res.ref);
}

/** OS-216: `ob tags`, the counts from GET /tags; printed by the same renderer as the local command. */
async function apiTags(ctx: ApiCtx): Promise<void> {
	await runTags({ flags: ctx.flags as Record<string, unknown>, mode: ctx.mode }, async (project) => (await ctx.client.tagCounts(project)).tags);
}

async function apiTag(ctx: ApiCtx): Promise<void> {
	const id = ctx.args[0];
	const tags = ctx.args.slice(1);
	if (!id || tags.length === 0) throw new UsageError("tag requires <id> <tag>...");
	if (ctx.flags.repo !== undefined || ctx.flags.project !== undefined) {
		unsupported("'ob tag --repo/--project'", "it also MOVES the item to that project, and POST /items/:id/tags only tags");
	}
	const res = await ctx.client.tags(id, { add: tags });
	emitId(ctx, res.id, res.ref);
}

async function apiUntag(ctx: ApiCtx): Promise<void> {
	const id = ctx.args[0];
	const tags = ctx.args.slice(1);
	if (!id || tags.length === 0) throw new UsageError("untag requires <id> <tag>...");
	const res = await ctx.client.tags(id, { remove: tags });
	emitId(ctx, res.id, res.ref);
}

/** A landing verb and its GitHub mirror, rendered from the outcome the server reports. */
function emitMove(ctx: ApiCtx, id: string, want: "closed" | "open", res: Parameters<typeof outcomeFrom>[0], out: (text: string) => void = print): void {
	const outcome = outcomeFrom(res);
	out(renderIssueSync(res.id ?? id, outcome, want, ctx.mode, res.ref));
	const drift = mirrorDriftWarning(id, outcome, want);
	if (drift) {
		warn(drift);
		ctx.exit = 1;
	}
}

/**
 * OB-1993: the close is the land (1589), and a land records the builder's tokens. Those live in THIS machine's
 * transcripts (or opencode DB), never on the API host, so the client asks which rows serve the item, reads each
 * one the close will land (building or handed-off) and sends the counts with the close. Best effort: a read
 * that fails sends nothing, and the server reads as it always did.
 */
async function closeLandById(ctx: ApiCtx, itemId: string): Promise<Record<number, { tokens: TokenUsage; pr_url: string | null }>> {
	const out: Record<number, { tokens: TokenUsage; pr_url: string | null }> = {};
	try {
		const res = await ctx.client.spinoffServing({ item_id: itemId });
		const rows = res.spinoffs.filter((row) => isReadyableStatus(row.status));
		// OS-163: each row's merged PR is read here too, where gh and the checkout are; the server records it
		// a config that cannot be read costs the PRs only, never the tokens
		const cfg = rows.length > 0 ? await ctx.client.spinoffConfig().then((r) => launchConfig(r.config), () => null) : null;
		for (const row of rows) out[row.id] = { tokens: readRowTokens(row), pr_url: cfg ? mergedPrUrlFor(rowRepoPathIn(cfg, row.repo), row.branch) : null };
	} catch (e) {
		// An older host (no serving route) is silent; anything else is named, since the land then reads on the server.
		if (!(e instanceof ApiError && e.status === 404)) warn(`spinoff: ${itemId}: token counts not read here (${(e as Error).message}); the land records what the server reads`);
	}
	return out;
}

function refuseDryRun(ctx: ApiCtx, command: string): void {
	if (ctx.flags["dry-run"]) {
		unsupported(`'ob ${command} --dry-run'`, "the API has no preview endpoint, and running it for real is not what --dry-run means");
	}
}

async function apiClose(ctx: ApiCtx): Promise<void> {
	const id = requireId(ctx, "close");
	refuseDryRun(ctx, "close");
	await apiCloseWithNote(ctx, id, ctx.flags.note, { github: ctx.flags["no-github"] ? false : undefined });
}

/**
 * `ob close <id> --note <note>`, also for a command that closes a ticket as its last step. `out` takes the
 * close's stdout line (default: printed), for a command that folds it into its own output.
 */
export async function apiCloseWithNote(
	ctx: ApiCtx,
	id: string,
	note: typeof ctx.flags.note,
	opts: { ownerYes?: boolean; github?: false | undefined; out?: ((text: string) => void) | undefined } = {},
): Promise<void> {
	const landById = await closeLandById(ctx, id);
	const res = await ctx.client.close(id, { owner_yes: opts.ownerYes ?? (ctx.flags["owner-yes"] === true), github: opts.github, note, actor: ctx.flags.holder, landById });
	emitMove(ctx, id, "closed", res, opts.out);
	// 1120: landing also retires the ticket's T3 threads, and T3 is on THIS machine, so the settle runs
	// here rather than on the host that performed the close. Best effort and loud: the close has already
	// happened, so a settle that cannot run is a warning, never a rollback.
	await settleClosedTicketThreads(ctx, id);
}

/**
 * Settle every T3 thread this ticket's spinoff rows opened (1120). The rows come over the API (they are
 * tracker data); the threads are settled here, because this is the machine with the T3 server.
 *
 * WHICH ROWS SERVE THE CLOSED ITEM IS DECIDED WHERE THE STORE IS (1163, 1226): this machine has no
 * database, and the decision turns on evidence only the tracker holds — namely whether some item's record
 * NAMES the row's ref as a ticket path, which is what stops a ref that collides with another item's id
 * (ref "1133": the readying-note ticket, whose mirror is item 1135) from joining that item's rows. So the
 * join is asked for in one read (`POST /spinoffs/serving`, the item id in the BODY — 357) rather than
 * re-derived here, and every send and every settle below still runs HERE, where T3 is.
 *
 * Nothing is asked of T3 when the ticket has no `t3` rows, and nothing else is asked of the API until the
 * one read shows there is nothing to settle: that is the only case that reads the row table again (has
 * this machine ever launched anything?) and the item's own record (which refs it answers to).
 */
async function settleClosedTicketThreads(ctx: ApiCtx, itemId: string): Promise<void> {
	let mine: SpinoffRow[];
	let unresolved = 0;
	try {
		const res = await ctx.client.spinoffServing({ item_id: itemId });
		mine = res.spinoffs;
		unresolved = res.unresolved?.length ?? 0;
		// 1226: a row the SERVER could not settle (a ref two items both name, or a failed read here) is
		// named. Its thread is left alone on purpose, and silence would let that read as "nothing to settle".
		for (const row of res.unresolved ?? []) warn(unresolvedRefWarning(itemId, row));
	} catch (err) {
		// 1205: a resolution that FAILED must not throw away the rows it can still vouch for — and 1226
		// decides WHICH those are. A row's record is trustworthy here exactly when a RESOLUTION chose it:
		// dispatch stamps the ref ITSELF only when no item names `wayfinder/tickets/<ref>-…`, so
		// `item_id !== ticket_ref` is path evidence while `item_id === ticket_ref` may be the old bare-id
		// stamp — the collision this ticket fixes, on the one path that cannot check it. Acting on that
		// would re-bind row 595 to the strip's item and tell the readying-note builder it had landed, which
		// is the outcome the pinned acceptance forbids; a MISSED settle, by contrast, self-heals on the next
		// close (and in 3 days without one). So the unchecked rows are left ALONE and named — never acted on
		// and never dropped in silence.
		try {
			const rows = (await ctx.client.spinoffs({})).spinoffs;
			mine = rows.filter((row) => row.item_id === itemId && row.item_id !== row.ticket_ref);
			const legacy = rows.filter((row) => row.item_id == null).length;
			const coincidence = rows.filter((row) => row.item_id === itemId && row.item_id === row.ticket_ref).length;
			unresolved = legacy + coincidence;
			warn(
				`t3: ${itemId} closed, but the rows that serve it could not be resolved (${(err as Error).message}), so ${unresolved} row${unresolved === 1 ? "" : "s"} could not be confirmed and ${unresolved === 1 ? "was" : "were"} left alone (${legacy} recording no item, ${coincidence} whose ref is also its own id)`,
			);
		} catch (err2) {
			warn(`t3: ${itemId} closed, but its T3 threads were not settled: ${(err2 as Error).message}`);
			return;
		}
	}
	// 1205: FIRST, and before anything that can wait or return early. A readying note STILL HELD by the
	// architect's thread for a row this land just retired was queued with `mode: queue`, so T3 delivers it
	// when the architect's turn ends: minutes AFTER the land it announces. The withdrawal depends on the
	// ARCHITECT's thread, never on a builder's, so it must not sit behind the no-thread-id return below (the
	// 1142 field-drop case) nor behind the land reply's own bounded wait (up to 30s), which is a window a
	// architect can end its turn inside. Same rows the serving read returned, and a legacy row (no `item_id`)
	// is IN them: the server resolved its ref where the store is (1226), which is the read this machine
	// cannot make — 1205's "a stamped row plus a legacy one is a real fleet mid-migration" is now the join's
	// own answer rather than a second arm bolted onto a string match.
	// OB-1670 (#80): a builder closing its own ticket from its own worktree keeps its own row out of the
	// land reply and the settle (`splitOwnRows`); its stale handoff note is withdrawn with the rest (1205).
	const { own, others, retired } = splitOwnRows(mine, checkoutRootOf());
	for (const row of own) if (ctx.mode === "human") print(ownCloseLine(itemId, row));
	for (const row of retired) if (ctx.mode === "human") print(retiredCloseLine(itemId, row));
	await withdrawHeldReadyNotes(ctx, itemId, mine);
	const targets = await closeTargets(others, itemId, warn, ctx.mode === "human" ? print : undefined);
	const threadIds = targets.map((r) => r.t3_thread_id).filter((id): id is string => !!id);
	if (threadIds.length === 0) {
		// A no-op that reports itself (1163) — the line this fix exists to add. Null when silence is right:
		// no thread was ever launched here, or the item's record names no other ref (never dispatched). And
		// never alongside an unresolved candidate (1226): "no spinoff row serves it" would contradict it.
		if (mine.length > 0 || unresolved > 0) return;
		let anyThreads = false;
		try {
			const rows = (await ctx.client.spinoffs({})).spinoffs;
			anyThreads = rows.some((r) => r.t3_thread_id);
			const item = (await ctx.client.item(itemId)).item;
			const line = unjoinedSettleLine(itemId, itemDispatchRefs({ id: itemId, body: item.body }), anyThreads);
			if (line) warn(line);
		} catch (err) {
			// A read that FAILED is its own fact, not "this ticket has no rows": folding it into the no-op
			// line would be the same silent join this change exists to remove, so it is named instead. A
			// machine that has never launched anything has nothing to be told, and stays quiet.
			if (anyThreads) {
				warn(`t3: ${itemId} closed, but its spinoff rows could not be joined to it: ${(err as Error).message}`);
			}
		}
		return;
	}
	// 1133: the land, announced back, BEFORE the settle, and to the SAME rows 1163 just joined. Measured on
	// the pinned build: a delivered message RE-ACTIVATES a thread, so a settle that runs first is undone by
	// the reply; and the reply waits (bounded) for its own turn to end, which is what lets the settle below
	// stick. A row with no recorded thread id is a named skip; a failed send is a warning, never a rollback
	// and never an exit code — this path's exit 1 means the GitHub mirror drifted, and a notifier is not a
	// gate.
	try {
		const replies = await replyLandedToBuilders(targets, itemId, {
			// The sha is looked up per ROW, through the row's own dispatch ref: a hand-charted ticket's row
			// carries the ref it was dispatched under (1124), while the closed item is its mirror (1134) — and
			// it is the dispatch ref the squash subject names.
			landShaFor: (row) => landCommitFor(worktreeRepoOf(row.worktree) ?? row.worktree, row.ticket_ref),
		});
		for (const reply of replies) {
			const rendered = renderLandReplyOutcome(reply);
			if (rendered.warning) warn(rendered.line);
			else if (ctx.mode === "human") print(rendered.line);
		}
	} catch (err) {
		warn(`t3: ${itemId} closed, but its builders were not told it landed: ${(err as Error).message}`);
	}
	// 1120/1133/1188: the settle, now that the land reply's own turn has ended. The retry inside
	// `settleThreadWithRetry` is what makes a re-activated builder that outlasts the reply's wait end up
	// settled in the SAME invocation instead of riding T3's 3-day auto-settle.
	let seam: T3Seam;
	try {
		seam = await t3Seam();
	} catch (err) {
		warn(`t3: ${itemId} closed, but its T3 threads were not settled: ${(err as Error).message}`);
		return;
	}
	for (const threadId of threadIds) {
		const settled = await settleThreadWithRetry(seam, threadId);
		const rendered = renderSettleOutcome({ ticket: itemId, threadId, ...settled });
		if (rendered.warning) warn(rendered.line);
		else if (ctx.mode === "human") print(rendered.line);
	}
}
/**
 * Withdraw the readying notes this land has made moot, from the rows the close already joined (1205).
 *
 * The architect's identity and its thread id come over the API (tracker data), while the QUEUE that holds
 * the note is read and withdrawn from HERE, where T3 is — the same split as the land reply above. Best
 * effort: the close stands whatever this does, and only a withdrawal or a failure says a word (the
 * ordinary land finds an empty architect queue, and `renderStaleNoteOutcome` prints nothing for that).
 */
async function withdrawHeldReadyNotes(ctx: ApiCtx, itemId: string, rows: SpinoffRow[]): Promise<void> {
	if (rows.length === 0) return;
	try {
		// OB-2255, OS-181: the note went to the ticket's team's sentinel, so it is withdrawn there.
		// The route is the ticket's, not the repo's, so it is read once.
		let route: ReturnType<typeof apiHandoffTarget> | null = null;
		const outcomes = await dropQueuedReadyNotes({
			rows,
			registry: apiAgentRegistry(ctx.client),
			targetFor: (_repo, dispatch) =>
				dispatch.by
					? apiHandoffTarget(ctx.client, { ticket_ref: itemId, dispatched_by: dispatch.by, dispatcher_thread_id: dispatch.threadId })
					: (route ??= apiHandoffTarget(ctx.client, { ticket_ref: itemId })),
		});
		for (const o of outcomes) {
			const rendered = renderStaleNoteOutcome(o);
			if (!rendered) continue;
			if (rendered.warning) warn(rendered.line);
			else if (ctx.mode === "human") print(rendered.line);
		}
	} catch (err) {
		warn(`t3: ${itemId} closed, but a queued readying note was not withdrawn: ${(err as Error).message}`);
	}
}

/** OB-2255: the API-backed `TeamBackend`: teams and role rows over the wire, the cwd's checkout resolved here. */
function apiTeamBackend(ctx: ApiCtx): TeamBackend {
	const { client } = ctx;
	const orNull = async <T>(run: () => Promise<T>): Promise<T | null> => {
		try {
			return await run();
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) return null;
			throw e;
		}
	};
	return {
		openRuns: async name => (await client.roleRuns(name)).runs,
		builds: apiBuildReads(client),
		list: async () => (await client.teams()).teams,
		show: (name) => orNull(async () => (await client.team(name)).team),
		add: async (input) => (await client.teamCreate(input)).team,
		edit: (name, patch) => orNull(async () => (await client.teamEdit(name, patch)).team),
		join: (name, projects) => client.teamJoin(name, projects),
		move: (name, project) => client.teamMove(name, project),
		leave: async (projects) => {
			await client.teamLeave(projects);
			throw new AppError("team leave: the server did not refuse it");
		},
		remove: (name, force) => client.teamRemove(name, force),
		dropRow: async (id) => (await client.agent({ action: "done", id, no_lease: true })).found,
		registry: apiAgentRegistry(client),
		cwdRepo: async () => {
			const cfg = launchConfig((await client.spinoffConfig()).config);
			const resolved = resolveRepoIn(cfg, checkoutOf(ctx.cwd), homedir());
			return worktreeRepoOf(resolved) ?? resolved;
		},
		homeOf: teamHomeOf,
		checkouts: async () => launchConfig((await client.spinoffConfig()).config).repoCheckouts,
		projects: async () => (await client.projects()).projects,
	};
}

async function apiT3(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0] ?? "doctor";
	// OB-2255: an unread flag is refused by name before anything crosses the wire, as the local path does.
	refuseUnreadFlags(`ob t3 ${sub}`, ctx.flags, t3SubcommandReads(ctx.args));
	if (sub === "broadcast") {
		// OB-2187: the architect rows come over the API, the threads are read and sent to here, where T3 is.
		const { broadcastInput, emitBroadcast } = await import("../commands/t3.ts");
		const { broadcast } = await import("../t3/broadcast.ts");
		const { audience, text } = broadcastInput(ctx.args, ctx.flags);
		const rows = audience === "architects" ? (await ctx.client.agents(true)).agents : [];
		emitBroadcast(ctx, await broadcast({ audience, text, rows, dryRun: ctx.flags["dry-run"] === true }));
		return;
	}
	if (sub === "night") {
		// The lock is read from home; the threads are read and sent to here, where T3 is.
		const { emitBroadcast, refuseNightArgs } = await import("../commands/t3.ts");
		const { t3Night } = await import("../t3/night.ts");
		refuseNightArgs(ctx.args);
		emitBroadcast(ctx, await t3Night({ until: (await homeNight(ctx)).lock?.until ?? null, dryRun: ctx.flags["dry-run"] === true }));
		return;
	}
	if (sub === "settle-sweep") {
		// OS-288: the rows come over the API, the threads are read and settled here, where T3 is.
		const { emitSettleSweep } = await import("../commands/t3.ts");
		const { refuseSweepArgs, settleSweep } = await import("../t3/settle-sweep.ts");
		refuseSweepArgs(ctx.args);
		const { readT3Seam } = await import("../t3/read.ts");
		const [spinoffs, agents, leases, teams] = await Promise.all([ctx.client.spinoffs({}), ctx.client.agents(true), ctx.client.leases(), ctx.client.teams()]);
		const runs = (await Promise.all(teams.teams.map((t) => ctx.client.roleRuns(t.name)))).flatMap((r) => r.runs);
		const roleThreads = runs.flatMap((r) => (r.thread_id ? [r.thread_id] : []));
		const rows = { spinoffs: spinoffs.spinoffs, agents: agents.agents, leases: leases.leases, roleThreads };
		emitSettleSweep(ctx, await settleSweep({ seam: await readT3Seam(), rows, dryRun: ctx.flags["dry-run"] === true }));
		return;
	}
	if (sub === "team") {
		await runTeam(ctx, apiTeamBackend(ctx));
		return;
	}
	if (sub === "architect" || sub === "sentinel" || sub === "muse") {
		await runRole(ctx, apiTeamBackend(ctx), sub, apiRoleBackend(ctx));
		return;
	}
	const { unreachableDatabase, unreachableStore } = await import("./run.ts");
	const { cmdT3, __setNoTeamSource } = await import("../commands/t3.ts");
	const { __setT3RowSource, apiT3RowSource } = await import("../t3/read.ts");
	const local: Ctx = {
		db: unreachableDatabase("t3"),
		store: unreachableStore("t3"),
		dbPath: "",
		mode: ctx.mode,
		flags: ctx.flags,
		args: ctx.args,
	};
	// 1124: the read subcommands join T3's threads to ob's rows, and on a client those rows come over
	// the API -- so the join is answered from the endpoint while the THREADS are read here, where T3 is.
	const restore = __setT3RowSource(apiT3RowSource(ctx.client));
	// The doctor's "teams" stage reads the projects over the API, since the local store is unreachable here.
	const { isScopingTracker } = await import("../team.ts");
	const restoreTeams = __setNoTeamSource(async () =>
		(await ctx.client.projects()).projects
			.filter((p) => !p.team_name && p.status !== "archived" && !isScopingTracker(p))
			.map((p) => p.id)
			.sort(),
	);
	try {
		await cmdT3(local);
	} finally {
		restoreTeams();
		restore();
	}
	if (local.exit !== undefined) ctx.exit = local.exit;
}

/** The role backend over the API: the runs, the team and the inbox cross the wire; T3 stays the caller's. */
export function apiRoleBackend(ctx: ApiCtx): import("../commands/role.ts").RoleBackend {
	const { client } = ctx;
	return {
		team: apiTeamBackend(ctx),
		night: () => homeNight(ctx),
		inbox: apiInboxBackend(ctx),
		open: async (team, role) => (await client.roleRuns(team, role)).runs,
		mark: async (team, role, t3Host, machine) => {
			const res = await client.roleRunMark(team, { role, t3_host: t3Host, machine });
			return { run: res.run, created: res.created === true };
		},
		update: async (team, id, patch) => (await client.roleRunUpdate(team, id, patch)).run,
		// OS-55: the brief's store facts and the note live on the server; pacing and gate facts are read here.
		briefFacts: async (team, role) => (await client.roleBrief(team, role)).facts,
		noteShown: async (team, runId) => {
			await client.roleNoteShown(team, runId);
		},
		note: async (team, role, body) => (await client.roleNote(team, { role, body })).run,
		readMessages: async (team, role, ids, by) => (await client.roleMessagesRead(team, role, ids, by)).messages,
		activity: (team) => client.roleActivity(team),
		idle: (team, observedRevision) => client.roleIdle(team, { role: "architect", observedRevision }),
		steps: {
			add: async (team, role, step) => (await client.roleStepAdd(team, { role, body: step.body, ticket: step.ticket ?? null })).step,
			open: async (team, role) => (await client.roleSteps(team, role)).steps,
			close: async (team, role, id, reason, note) => (await client.roleStepUpdate(team, id, { role, reason, note: note ?? null })).step,
			sent: async (team, role, id, runId) => (await client.roleStepUpdate(team, id, { role, sent_run: runId })).step,
		},
		hold: {
			acquire: async (resource, holder, ttlS) => (await client.acquireLease({ resource, holder, ttl_s: ttlS })).ok,
			refresh: async (resource, holder) => (await client.acquireLease({ resource, holder, ttl_s: DEFAULT_LEASE_TTL_S, heartbeat: true })).ok,
			release: (resource, holder) => client.releaseLease(resource, { holder }),
		},
		// OS-145: `model_routes` is the server's config row.
		configIo: apiConfigIo(client),
	};
}

/** `ob role tick` over the API (OS-67): the findings are read on the server, the inbox and runs cross the wire, T3 is here. */
function apiTickBackend(ctx: ApiCtx): import("../commands/role-tick.ts").TickBackend {
	const { client } = ctx;
	return {
		role: apiRoleBackend(ctx),
		inbox: apiInboxBackend(ctx),
		teams: () => apiTeamBackend(ctx).list(),
		checkouts: async () => launchConfig((await client.spinoffConfig()).config).repoCheckouts,
		dependencyReleases: async team => {
			try {
				return await client.dependencyReleases(team);
			} catch (e) {
				if (e instanceof ApiError && e.status === 404 && e.code === "unknown_endpoint") return { written: [] };
				throw e;
			}
		},
		staleBuilder: async (team, hint) => (await client.staleBuilder(team, hint)).id,
		findings: async (team, usage) => (await client.roleTick(team, usage)).findings,
		conflicts: async () => (await import("./spinoff-client.ts")).apiConflictSource(ctx),
		// The night lock is the user's, so it is read from home whichever server the tick's team is on.
		night: () => homeNight(ctx),
		// OS-311: the server claims the due jobs and fires the role ones; a claimed command runs here, never on the server.
		schedules: {
			tick: (input) => client.scheduleTick(input),
			finish: (runId, outcome) => client.scheduleRunFinish(runId, outcome),
		},
	};
}

/** `ob role` over the API: the runs and the team cross the wire, the thread is read, launched and settled here. */
async function apiRole(ctx: ApiCtx): Promise<void> {
	const { runRoleCommand } = await import("../commands/role.ts");
	await runRoleCommand(ctx, apiRoleBackend(ctx), undefined, apiTickBackend(ctx));
}

/** `ob send` / `ob inbox` over the API: the messages live on the server, so any machine reaches them. */
export function apiInboxBackend(ctx: ApiCtx): import("../commands/inbox.ts").InboxBackend {
	const { client } = ctx;
	return {
		send: async (input) => {
			const res = await client.roleMessageSend(input.team, {
				role: input.role,
				from: input.from,
				kind: input.kind,
				ref: input.ref ?? null,
				body: input.body,
				client_key: input.clientKey ?? null,
			});
			return { message: res.message, created: res.created };
		},
		list: async (team, role, all) => (await client.roleMessages(team, role, !all)).messages,
		read: async (team, role, ids, by) => (await client.roleMessagesRead(team, role, ids, by)).messages,
	};
}

async function apiSend(ctx: ApiCtx): Promise<void> {
	const { runSend } = await import("../commands/inbox.ts");
	const { deliverToRole } = await import("../role-deliver.ts");
	const { t3Seam } = await import("../t3/dispatch.ts");
	const inbox = apiInboxBackend(ctx);
	// OS-56: the messages and the runs live on the server; the delivery into T3 runs here, where T3 is.
	await runSend(ctx, inbox, (team, role) => deliverToRole(apiRoleBackend(ctx), inbox, () => t3Seam(), team, role));
}

async function apiInbox(ctx: ApiCtx): Promise<void> {
	const { runInbox } = await import("../commands/inbox.ts");
	await runInbox(ctx, apiInboxBackend(ctx));
}

async function apiReopen(ctx: ApiCtx): Promise<void> {
	const id = requireId(ctx, "reopen");
	refuseDryRun(ctx, "reopen");
	const res = await ctx.client.reopen(id, { github: ctx.flags["no-github"] ? false : undefined, note: ctx.flags.note, actor: ctx.flags.holder });
	emitMove(ctx, id, "open", res);
}

function simpleState(action: ObApiStateAction, command: string): (ctx: ApiCtx) => Promise<void> {
	return async (ctx) => {
		const id = requireId(ctx, command);
		const reason = ctx.flags.reason ?? (action === "block" ? ctx.flags.note : undefined);
		if (action === "block" && !reason) throw new UsageError("block requires --reason <r> (or --note <r>)");
		const res = await ctx.client.state(id, {
			action,
			reason,
			owner: ctx.flags.owner,
			note: ctx.flags.note,
			actor: ctx.flags.holder,
		});
		emitId(ctx, res.id, res.ref);
	};
}

async function apiState(ctx: ApiCtx): Promise<void> {
	const id = ctx.args[0];
	const to = ctx.args[1];
	if (!id || !to) throw new UsageError("state requires <id> <state>");
	// OS-172: a repair is a CLI-only way out; over the API it would quietly become an ordinary checked move.
	if (ctx.flags.repair !== undefined) throw new UsageError("--repair runs only against a local store, not over the API");
	// `state <id> done` IS `close <id>` (#77): landing an item also closes its linked GitHub issue. The
	// endpoint refuses `done` for exactly that reason, so the client routes it to the door that does the
	// whole job rather than letting the refusal reach a human who meant to land something.
	if (to === "done") {
		refuseDryRun(ctx, "state");
		const landById = await closeLandById(ctx, id);
		const res = await ctx.client.close(id, { owner_yes: ctx.flags["owner-yes"] === true, github: ctx.flags["no-github"] ? false : undefined, note: ctx.flags.note, actor: ctx.flags.holder, landById });
		emitMove(ctx, id, "closed", res);
		return;
	}
	const res = await ctx.client.state(id, {
		action: "set",
		status: to,
		reason: ctx.flags.reason,
		owner: ctx.flags.owner,
		note: ctx.flags.note,
		actor: ctx.flags.holder,
	});
	// OB-1928: a `set open` on a done item is a reopen, and the server mirrored it; report it like `ob reopen`.
	if (res.tracker) {
		emitMove(ctx, id, "open", res.tracker);
		return;
	}
	emitId(ctx, res.id, res.ref);
}

// --- the coordination core ---------------------------------------------------------------------------

async function apiAgents(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "reset") {
		if (ctx.args[1] !== undefined) {
			throw new UsageError(`unexpected argument '${ctx.args[1]}' (agents reset [--dry-run])`);
		}
		const dryRun = ctx.flags["dry-run"] === true;
		const res = await ctx.client.agentsReset({ dry_run: dryRun });
		if (ctx.mode === "json") {
			print(JSON.stringify({ dry_run: res.dry_run, agents: res.agents, leases: res.leases }, null, 2));
			return;
		}
		if (ctx.mode === "quiet") {
			print([...res.agents, ...res.leases].join("\n"));
			return;
		}
		print(formatAgentsReset({ agents: res.agents, leases: res.leases }, res.dry_run));
		return;
	}
	if (sub !== undefined) {
		throw new UsageError(`unknown agents subcommand '${sub}' (reset)`);
	}
	const res = await ctx.client.agents(ctx.flags.all === true);
	// The server already resolved each row's effective launcher (its own, else its spinoff's).
	const rows = res.agents;
	if (ctx.mode === "json") {
		print(JSON.stringify(rows, null, 2));
		return;
	}
	if (ctx.mode === "quiet") {
		print(rows.map((r) => r.id).join("\n"));
		return;
	}
	if (rows.length === 0) {
		print("no active agents");
		return;
	}
	print(
		rows
			.map((r) => {
				const state = r.expired ? "expired" : agentStateLabel(r.status, r.run);
				const note = r.note ? `\t— ${agentNoteText(r.status ?? "", r.note)}` : "";
				return `${r.id}\t${state}\t${r.launcher ?? "-"}\t${r.ticket ?? "-"}\t${r.branch ?? "-"}\tbeat ${r.heartbeat_at}${note}`;
			})
			.join("\n"),
	);
}

/** `ob inflight` over the API. The three reads are already cut to the token's projects by the server. */
async function apiInflight(ctx: ApiCtx): Promise<void> {
	if (ctx.args[0] !== undefined) throw new UsageError(`unexpected argument '${ctx.args[0]}' (inflight [--project <p>])`);
	if (ctx.merged) return mergedInflight(ctx);
	const [spinoffs, leases, projects] = await Promise.all([ctx.client.spinoffs({}), ctx.client.leases(), ctx.client.projects()]);
	const name = ctx.flags.project;
	const only = name ? findInflightProject(name, projects.projects) : null;
	if (name && !only) throw new UsageError(`no project '${name}'`);
	emitInflight(composeInflight({ spinoffs: spinoffs.spinoffs, leases: leases.leases, projects: projects.projects, only }), ctx.mode, print);
}

async function apiAgent(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	const self = leaseHolderId();

	// "Should this Mac stay awake?" (098). StayAwake polls it, so it is the one agent read whose caller is
	// a timer rather than a person: a refusal here does not annoy anybody, it lets the machine sleep in the
	// middle of a build. The server derives `active` from the count, so the two cannot disagree about what
	// counts as alive.
	if (sub === "active") {
		const min = ctx.flags.within ? Number(ctx.flags.within) : undefined;
		if (min !== undefined && (!Number.isFinite(min) || min <= 0)) {
			throw new UsageError("agent active --within must be a positive number of minutes");
		}
		const res = await ctx.client.agentActive({ within_min: min });
		if (ctx.mode === "json") print(JSON.stringify({ active: res.active, count: res.count, within_min: res.within_min }));
		else print(res.active ? `active (${res.count} within ${res.within_min}m)` : `dormant (none within ${res.within_min}m)`);
		return;
	}

	if (sub === "register") {
		// 417: same rule as cmdAgent — register is a registry write (POST /agents).
		// It must never open a local launch or write a launch request or open a tab.
		const rawStatus = str(ctx.flags, "status");
		const status = rawStatus ? parseAgentStatus(rawStatus) : null;
		if (rawStatus && !status) {
			throw new UsageError(`--status must be one of ${AGENT_STATUSES.join("|")}`);
		}
		if (ctx.flags["spawn-failed"] === true) {
			unsupported("'ob agent register --spawn-failed'", "invalidating the spinoff row is not part of POST /agents yet");
		}
		const ttlS = ctx.flags.ttl ? Number(ctx.flags.ttl) : DEFAULT_AGENT_TTL_S;
		if (!Number.isFinite(ttlS) || ttlS <= 0) {
			throw new UsageError("agent register --ttl must be a positive number of seconds");
		}
		const id = str(ctx.flags, "id") ?? self;
		// The branch and worktree are THIS checkout's, so they are read here and sent. The deleted ssh
		// split resolved machine facts on the client for the same reason.
		const git = ctx.git(ctx.cwd);
		const req: AgentRequest = {
			action: "register",
			id,
			ticket: str(ctx.flags, "ticket") ?? null,
			worktree: str(ctx.flags, "worktree") ?? git.worktree ?? null,
			branch: str(ctx.flags, "branch") ?? git.branch ?? null,
			status: status ?? null,
			note: str(ctx.flags, "note") ?? null,
			launcher: str(ctx.flags, "launcher") ?? null,
			session_id: str(ctx.flags, "session") ?? null,
			ttl_s: ttlS,
			no_lease: ctx.flags["no-lease"] === true,
			holder: str(ctx.flags, "holder") ?? null,
		};
		// A ticket held by a live foreign session comes back as a 409 whose message is the CLI's own
		// refusal wording (the server raises the same AppError `ob agent register` does), so it is printed
		// as-is rather than re-worded here.
		const res = await ctx.client.agent(req);
		const row = res.agent;
		if (!row) throw new UsageError(`register '${id}' returned no agent row`);
		// 1579: the thread is on THIS machine's T3, so the client moves its title, as cmdAgent does.
		const titleWarning = await titleSyncWarning(row, status);
		if (titleWarning) warn(titleWarning);
		if (ctx.mode === "json") print(JSON.stringify(row, null, 2));
		else if (ctx.mode === "quiet") print(row.id);
		else print(`registered ${row.id} — ${row.status}${row.ticket ? ` on ${row.ticket}` : ""}`);
		return;
	}

	if (sub === "heartbeat") {
		const id = ctx.args[1] ?? str(ctx.flags, "id") ?? self;
		const res = await ctx.client.agent({ action: "heartbeat", id });
		// OB-1922: an expired lease is acquired afresh, never revived, and the builder is told.
		if (res.reacquired_leases && res.reacquired_leases.length > 0) warn(`note: ${formatReacquiredLeases(id, res.reacquired_leases)}`);
		// OS-110: a lease another session took is printed and fails the beat, as cmdAgent does.
		const lost = res.lost_leases ?? [];
		for (const hold of lost) warn(formatLostLease(hold));
		if (ctx.mode !== "quiet") print(`beat ${id}`);
		if (lost.length > 0) ctx.exit = 1;
		return;
	}

	if (sub === "done") {
		const id = ctx.args[1] ?? str(ctx.flags, "id") ?? self;
		const res = await ctx.client.agent({ action: "done", id, no_lease: ctx.flags["no-lease"] === true });
		const kept = res.kept ?? [];
		if (ctx.mode === "json") {
			print(JSON.stringify({ id, done: res.found, released: res.released, kept }, null, 2));
		} else if (ctx.mode !== "quiet") {
			const bits = [res.found ? `done ${id}` : `no agent '${id}'`];
			if (res.released.length) bits.push(`released ${res.released.join(", ")}`);
			if (kept.length) bits.push(`kept ${kept.join(", ")}`);
			print(bits.join(", "));
		}
		return;
	}

	throw new UsageError(`unknown agent subcommand '${sub ?? ""}' (register|heartbeat|done)`);
}

/** What a refused release/heartbeat says when the server carried no recorded row to name a holder from. */
function notHeldWithoutRow(verb: "release" | "heartbeat", resource: string, caller: string): string {
	const nothing = verb === "release" ? "nothing released" : "nothing beaten";
	return `${resource} is not ${caller}'s to ${verb}, ${nothing}: run 'ob lease status' to see who the row names`;
}

/** OB-2041: `ob ports` reads THIS machine (ss or lsof, ufw, the LAN address) and the shared lease table over the API. */
async function apiPorts(ctx: ApiCtx): Promise<void> {
	const io: PortsIo = {
		...machineIo,
		leases: async () => (await ctx.client.leases()).leases,
		acquire: async (resource, holder, ttlS) => {
			const r = await ctx.client.acquireLease({ resource, holder, ttl_s: ttlS });
			return { ok: r.ok, holder: r.holder };
		},
		release: async (resource, holder) => {
			await ctx.client.releaseLease(resource, { holder });
		},
		defaultHolder: leaseHolderId,
	};
	await runPorts({ args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode }, io);
}

async function apiLease(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	const holderOf = (): string => {
		const v = ctx.flags.holder;
		return typeof v === "string" && v.trim() ? v.trim() : leaseHolderId();
	};

	if (sub === "acquire") {
		// normalizeLeaseResource is pure, and the key must be canonical BEFORE it crosses the wire or the
		// two sides protect different strings.
		const resource = ctx.args[1] ? normalizeLeaseResource(ctx.args[1]) : undefined;
		if (!resource) throw new UsageError("lease acquire requires a <resource>");
		const ttlS = ctx.flags.ttl ? Number(ctx.flags.ttl) : DEFAULT_LEASE_TTL_S;
		if (!Number.isFinite(ttlS) || ttlS <= 0) {
			throw new UsageError("lease acquire --ttl must be a positive number of seconds");
		}
		const holder = holderOf();
		const wait = ctx.flags.wait === true;
		const attempt = () => ctx.client.acquireLease({ resource, holder, ttl_s: ttlS });
		let result: Awaited<ReturnType<typeof attempt>>;
		try {
			result = wait ? await waitUntilAcquired(attempt, { resource, log: warn, title: leaseWaitTitle(resource, warn) }) : await attempt();
		} catch (err) {
			// A titled wait stopped by Ctrl-C or SIGTERM: the title is back, so exit as the signal would have (OB-2153).
			if (!(err instanceof LeaseWaitSignalled)) throw err;
			ctx.exit = err.exitCode;
			return;
		}
		if (ctx.mode === "json") {
			print(JSON.stringify({ resource, ok: result.ok, holder: result.holder }, null, 2));
		} else if (ctx.mode === "quiet") {
			if (result.ok) print(holder);
		} else if (result.ok) {
			print(`acquired ${resource} (holder ${result.holder}, ttl ${ttlS}s)`);
		} else {
			print(`denied: ${resource} held by ${result.holder}`);
		}
		if (!result.ok) ctx.exit = 1;
		return;
	}

	if (sub === "run") {
		const { resource, holder, command, ttlS, heartbeatMs, capS } = planLeaseRun(ctx.args, ctx.flags);
		ctx.exit = await runUnderLease({
			resource,
			holder,
			command,
			heartbeatMs,
			capS,
			io: {
				acquire: async () => {
					const r = await ctx.client.acquireLease({ resource, holder, ttl_s: ttlS });
					return { ok: r.ok, holder: r.holder };
				},
				release: async () => (await ctx.client.releaseLease(resource, { holder, force: false })).released,
			},
			log: warn,
		});
		return;
	}

	if (sub === "release") {
		const resource = ctx.args[1] ? normalizeLeaseResource(ctx.args[1]) : undefined;
		if (!resource) throw new UsageError("lease release requires a <resource>");
		const holder = holderOf();
		const force = ctx.flags.force === true;
		const res = await ctx.client.releaseLease(resource, { holder, force });
		if (ctx.mode === "json") {
			print(JSON.stringify({ resource, released: res.released, holder, force, recorded: res.recorded ?? null }, null, 2));
		} else if (ctx.mode !== "quiet") {
			if (res.released) print(force ? `released ${resource} (forced)` : `released ${resource}`);
			else if (res.recorded) print(formatNotHeld("release", resource, holder, res.recorded));
			else print(notHeldWithoutRow("release", resource, holder));
		}
		// A release that released nothing is a FAILURE the caller must see (#75).
		if (!res.released) ctx.exit = 1;
		return;
	}

	if (sub === "heartbeat") {
		const resource = ctx.args[1] ? normalizeLeaseResource(ctx.args[1]) : undefined;
		if (!resource) throw new UsageError("lease heartbeat requires a <resource>");
		const holder = holderOf();
		const res = await ctx.client.acquireLease({ resource, holder, ttl_s: DEFAULT_LEASE_TTL_S, heartbeat: true });
		if (ctx.mode === "json") {
			print(JSON.stringify({ resource, beat: res.ok, holder, recorded: res.recorded ?? null, ...(res.error ? { error: res.error } : {}) }, null, 2));
		} else if (ctx.mode !== "quiet") {
			if (res.ok) print(`beat ${resource} (holder ${holder})`);
			// OB-1922: the caller's own lease, expired: the server refused to revive it.
			else if (res.error === "LeaseExpiredError") print(new LeaseExpiredError(resource, holder).message);
			else if (res.recorded) print(formatNotHeld("heartbeat", resource, holder, res.recorded));
			else print(notHeldWithoutRow("heartbeat", resource, holder));
		}
		if (!res.ok) ctx.exit = 1;
		return;
	}

	if (sub === "status" || sub === undefined) {
		// OB-1922: the sweep is housekeeping, so no API failure of it fails the read (a server from before
		// the sweep answers 404; any other failure is said and the listing still prints).
		let swept: string[] = [];
		try {
			swept = (await ctx.client.sweepLeases()).swept;
		} catch (err) {
			if (!(err instanceof ApiError)) throw err;
			if (ctx.mode !== "quiet" && ctx.mode !== "json") warn(`note: expired leases not swept: ${err.message}`);
		}
		const { leases: rows } = await ctx.client.leases();
		if (swept.length > 0 && ctx.mode !== "quiet" && ctx.mode !== "json") {
			warn(`swept ${swept.length} lease(s) expired for over a day: ${swept.join(", ")}`);
		}
		if (ctx.mode === "json") {
			print(JSON.stringify(rows, null, 2));
			return;
		}
		if (ctx.mode === "quiet") {
			print(rows.map((r) => r.resource).join("\n"));
			return;
		}
		if (rows.length === 0) {
			print("no active leases");
			return;
		}
		print(
			rows
				.map((r) => {
					const state = r.expired ? "expired" : "held";
					return `${r.resource}\t${state}\t${r.holder ?? "-"}\tttl=${r.ttl_s ?? "-"}s\tsince ${r.acquired_at ?? "-"}\tbeat ${r.heartbeat_at ?? "-"}`;
				})
				.join("\n"),
		);
		return;
	}

	throw new UsageError(`unknown lease subcommand '${sub}' (acquire|run|release|heartbeat|status)`);
}

// --- the credential store (357) -----------------------------------------------------------------------
//
// `ob secret get` is the one command in ob whose whole job is to produce a credential on stdout, and over
// the API that means a plaintext value crosses the wire. The owner weighed that and asked for it (the trade
// and its three layers are written out in contract.ts); what this half owes him is that the value goes
// from the response straight to stdout and touches nothing else on the way -- no log, no error message,
// no `--json` envelope, and no URL. The name does not go in a URL either: every call below is a POST.

async function apiSecret(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];

	if (sub === "get") {
		const name = ctx.args[1];
		if (!name) throw new UsageError("secret get requires a <name>");
		const res = await ctx.client.readSecret({ name });
		// Verbatim to stdout, exactly as the local command does, so `$(ob secret get linear)` is the same
		// string on either path. printRaw and not print: no trailing formatting, no mode branching, and
		// nothing that could put the value through a renderer.
		printRaw(`${res.value}\n`);
		return;
	}

	if (sub === "set") {
		const name = ctx.args[1];
		if (!name) throw new UsageError("secret set requires a <name> (value is read from stdin)");
		const value = (await Bun.stdin.text()).trim();
		if (!value) {
			throw new UsageError("secret set: no value on stdin (pipe the value in, e.g. `pbpaste | ob secret set <name>`)");
		}
		const res = await ctx.client.setSecret({ name, value });
		if (ctx.mode === "json") print(JSON.stringify({ name: res.name, set: true }));
		else if (ctx.mode !== "quiet") print(`set secret \`${res.name}\``);
		return;
	}

	if (sub === "list") {
		const res = await ctx.client.secrets();
		print(renderSecretList(res.secrets, ctx.mode));
		return;
	}

	if (sub === "rm") {
		const name = ctx.args[1];
		if (!name) throw new UsageError("secret rm requires a <name>");
		const res = await ctx.client.removeSecret({ name });
		if (ctx.mode === "json") print(JSON.stringify({ name: res.name, removed: res.removed }));
		else if (ctx.mode !== "quiet") print(`removed secret \`${res.name}\``);
		return;
	}

	if (sub === "import") {
		// NOT served, and refused rather than routed: `import` copies the token FILES on the machine it runs
		// on into the store. Sent to the API it would import the SERVER's files while the person meant the
		// ones on the laptop in front of them -- a command that exits 0 having done something else.
		const files = Object.values(KNOWN_SECRETS).map((k) => `${DEFAULTS[k.pathSetting]} (${k.label}, unless setting ${k.pathSetting} moves it)`);
		unsupported(
			"'ob secret import'",
			`it reads the plaintext token FILES on the machine it runs on, and over the API that would import the SERVER's files rather than this machine's: ${files.join(", ")}. To store one from here: ob secret set <name>`,
		);
	}

	throw new UsageError(`unknown secret subcommand '${sub ?? ""}' (set|get|list|rm|import)`);
}

// `ob env`: a shared project's secrets over /projects/:p/secrets. The server checks the grant and
// writes the audit event; this side only formats, exactly as the local command does (commands/env.ts).
async function apiEnv(ctx: ApiCtx): Promise<void> {
	const backend: EnvBackend = {
		list: (project) => ctx.client.projectSecrets(project),
		read: (project, req) => ctx.client.readProjectSecret(project, req),
		set: (project, req) => ctx.client.setProjectSecret(project, req),
		rotate: (project, req) => ctx.client.rotateProjectSecret(project, req),
		remove: (project, req) => ctx.client.removeProjectSecret(project, req),
	};
	const code = await runEnv({ args: ctx.args, flags: { project: flagStr(ctx, "project"), version: flagStr(ctx, "version") }, mode: ctx.mode, backend });
	if (code !== undefined && code !== 0) ctx.exit = code;
}

// `ob cloudflare` (1756): the Cloudflare call is made from THIS machine; only the token travels, over the
// same POST /secrets/read `ob secret get` uses. A missing name is null, not an error, so the account id
// (an optional zone filter) can be absent.
async function apiCloudflare(ctx: ApiCtx): Promise<void> {
	await runCloudflare(ctx.args, ctx.flags, ctx.mode, {
		fetch: ctx.cloudflareFetch ?? fetch,
		secret: async (name) => {
			try {
				return (await ctx.client.readSecret({ name })).value;
			} catch (e) {
				if (e instanceof ApiError && e.status === 404) return null;
				throw e;
			}
		},
	});
}

async function apiCreds(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];

	if (sub === "check") {
		const name = ctx.args[1];
		const all = ctx.flags.all === true;
		if (!name && !all) throw new UsageError(`creds check requires a <name> (${CREDENTIAL_NAMES.join("|")}|google-account-<name>) or --all`);
		// The check runs where the credentials are, which is the API host. That is the point rather than a
		// limitation: a laptop asking Cloudflare with a token it cannot read would be checking nothing.
		const res = await ctx.client.credsCheck(all ? { all: true } : { name });
		print(renderCredentialChecks(res.checks, ctx.mode));
		const failed = failedChecks(res.checks, ctx.mode);
		if (failed) print(failed);
		if (res.checks.some((r) => !r.ok)) ctx.exit = 1; // same exit contract as the local command (1655)
		return;
	}

	if (sub !== undefined) throw new UsageError(`unknown creds subcommand '${sub}' (check)`);

	const res = await ctx.client.creds();
	print(renderCredentialInventory(res.credentials, ctx.mode));
}

/** OB-2173: `ob review readers` over the config endpoint (the review_readers key). */
async function apiReview(ctx: ApiCtx): Promise<void> {
	await runReview(ctx.args, ctx.flags, ctx.mode, apiConfigIo(ctx.client));
}

async function apiConfig(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	// The client's OWN pointer is not a config key: it is OMNISLASH_API / ~/.omnislash_api_url (353), and
	// `remote_host` is the OLD ssh-hop key. Writing it into the SERVER's table from a client would make
	// the server point somewhere else, so both get and set refuse by name.
	const refuseRemoteHost = (key: string): void => {
		throw new UsageError(
			[
				`'config ${sub} ${key}' is about THIS machine's API pointer, not a server setting.`,
				`  ob reads its API address from OMNISLASH_API (env) or ~/.omnislash_api_url (file), never a config key.`,
				`  refusing rather than reading/writing '${key}' in the SERVER's config table.`,
			].join("\n"),
		);
	};

	if (sub === undefined) {
		const res = await ctx.client.config();
		if (ctx.mode === "json") {
			print(JSON.stringify(res.config, null, 2));
			return;
		}
		print(res.config.map((r) => `${r.key}=${r.value ?? ""}`).join("\n"));
		return;
	}
	if (sub === "get") {
		const key = ctx.args[1];
		if (!key) throw new UsageError("config get requires <key>");
		if (key === "remote_host") refuseRemoteHost(key);
		const res = await ctx.client.config(key);
		print(res.config[0]?.value ?? "");
		return;
	}
	if (sub === "set") {
		const key = ctx.args[1];
		const value = ctx.args.slice(2).join(" ");
		if (!key) throw new UsageError("config set requires <key> <value>");
		if (key === "remote_host") refuseRemoteHost(key);
		await ctx.client.configSet({ key, value });
		print(value);
		return;
	}
	throw new UsageError(`unknown config subcommand '${sub}' (get|set)`);
}

function factsFromPairing(pairing: {
	unlinked_ob_ids: number[];
	spinoffs: Array<{ ticket_ref: string; branch: string; base_sha: string | null; status: string }>;
}): LandedStoreFacts {
	const allSpinoffs = pairing.spinoffs.map((s) => ({
		ticket_ref: s.ticket_ref,
		branch: s.branch,
		base_sha: s.base_sha,
	}));
	return {
		unlinkedObItems: new Set(pairing.unlinked_ob_ids),
		mergedSpinoffs: pairing.spinoffs
			.filter((s) => s.status === "merged")
			.map((s) => ({ ticket_ref: s.ticket_ref, branch: s.branch, base_sha: s.base_sha })),
		allSpinoffs,
	};
}

function linksFromPairing(pairing: {
	issues: Array<{ id: string; type?: string | undefined; status: string; title: string; issue: number; repo: string }>;
}): LinkedItem[] {
	return pairing.issues.map((l) => ({
		item_id: l.id,
		type: l.type,
		status: l.status,
		title: l.title,
		ref: { repo: l.repo, number: l.issue },
	}));
}

async function apiIssueLanded(ctx: ApiCtx): Promise<void> {
	const arg = ctx.args[1];
	if (!arg) throw new UsageError("issue landed requires an <item-id|#issue>");
	const pairing = await ctx.client.issuePairing();
	const checkout = resolveTrackerCheckout({
		cwd: ctx.cwd,
		explicit: ctx.flags.repo,
		trackerRepo: pairing.tracker_repo,
	});
	const refs: CheckedRef[] = [];
	let itemId: string | null = null;
	let issue: number | null = null;
	if (arg.startsWith("#") || arg.includes("://")) {
		const parsed = parseIssueArg(arg);
		issue = parsed.number;
		refs.push({ namespace: "issue", number: issue, via: "asked" });
		const linked = pairing.issues.find(
			(l) => l.issue === issue && sameRepo(l.repo, parsed.repo ?? pairing.tracker_repo),
		);
		if (linked) {
			itemId = linked.id;
			if (/^\d+$/.test(itemId)) refs.push({ namespace: "ob", number: Number(itemId), via: "link" });
		}
	} else {
		// 1949: a `PS-12` ref (or an alias) is resolved by the server to its item, whose current ref is checked too.
		const viaRef = pairing.item_ids.includes(arg) ? null : ticketRefMention(arg)?.namespace === "ref" ? (await ctx.client.item(arg).catch(() => null))?.item ?? null : null;
		if (!pairing.item_ids.includes(arg) && !viaRef) throw new AppError(`no item with id '${arg}'`);
		itemId = viaRef?.id ?? arg;
		if (/^\d+$/.test(itemId)) refs.push({ namespace: "ob", number: Number(itemId), via: "asked" });
		for (const r of new Set([arg, viaRef?.ref].filter((x): x is string => !!x))) {
			const m = ticketRefMention(r);
			if (m?.namespace === "ref" && !refs.some((x) => x.namespace === "ref" && x.key === m.key && x.number === m.number)) {
				refs.push({ ...m, via: "asked" });
			}
		}
		const link = pairing.issues.find((l) => l.id === itemId);
		if (link) {
			issue = link.issue;
			refs.push({ namespace: "issue", number: issue, via: "link" });
		}
	}
	const state = await readRepoState(checkout, undefined, factsFromPairing(pairing));
	const report = landedIn(state, refs);
	// OB-1700: a bare number is the internal id; say when the ticket shown as OB-<n> is another item.
	const rivalNote = rivalRefNote(arg, /^\d+$/.test(arg) ? ((await ctx.client.item(`OB-${Number(arg)}`).catch(() => null))?.item?.id ?? null) : null);
	if (ctx.mode === "json") {
		print(JSON.stringify({ item: itemId, issue, ...report, ...(rivalNote ? { note: rivalNote } : {}) }, null, 2));
		return;
	}
	if (ctx.mode === "quiet") {
		print(report.answer === "landed" ? "landed" : report.answer === "could-not-tell" ? "could-not-tell" : "not-landed");
		return;
	}
	print(renderLanded(report, arg, itemId !== null && issue !== null, rivalNote));
}

async function apiIssueDrift(ctx: ApiCtx): Promise<void> {
	const [pairing, gh] = await Promise.all([ctx.client.issuePairing(), ctx.client.githubIssues()]);
	const checkout = resolveTrackerCheckout({
		cwd: ctx.cwd,
		explicit: ctx.flags.repo,
		trackerRepo: pairing.tracker_repo,
	});
	const rows = await computeDrift({
		checkout,
		trackerRepo: pairing.tracker_repo,
		issues: gh.issues.map((i) => ({
			number: i.number,
			title: i.title,
			state: i.state,
			assignees: [],
			labels: [],
			body: null,
			url: "",
		})),
		facts: factsFromPairing(pairing),
		links: linksFromPairing(pairing),
	});
	if (ctx.mode === "json") {
		print(JSON.stringify({ repo: pairing.tracker_repo, drift: rows }, null, 2));
		return;
	}
	if (ctx.mode === "quiet") {
		print(rows.map((r) => `#${r.issue}`).join("\n"));
		return;
	}
	print(renderDrift(pairing.tracker_repo, rows));
}

async function apiIssueReconcile(ctx: ApiCtx): Promise<void> {
	const limit = ctx.flags.limit ? Number(ctx.flags.limit) : 25;
	if (!Number.isFinite(limit) || limit <= 0) throw new UsageError(`invalid --limit '${ctx.flags.limit}'`);
	const res = await ctx.client.issueReconcile(limit);
	if (ctx.mode === "json") {
		print(JSON.stringify({ repo: res.repo, candidates: res.candidates }, null, 2));
		return;
	}
	if (ctx.mode === "quiet") {
		print(res.candidates.map((c) => `${c.item_id} #${c.issue}`).join("\n"));
		return;
	}
	print(renderReconcile(res.repo, res.candidates));
}

async function apiIssue(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0] ?? "list";

	// 389: landed/drift SPLIT — pairing from the API, git HERE. Do not send the caller to the host.
	if (sub === "landed") {
		await apiIssueLanded(ctx);
		return;
	}
	if (sub === "drift") {
		await apiIssueDrift(ctx);
		return;
	}
	if (sub === "reconcile") {
		await apiIssueReconcile(ctx);
		return;
	}

	if (sub === "list") {
		const res = await ctx.client.issueLinks();
		const links = res.issues;
		if (ctx.mode === "json") {
			print(JSON.stringify(links, null, 2));
			return;
		}
		if (ctx.mode === "quiet") {
			print(links.map((l) => l.id).join("\n"));
			return;
		}
		if (links.length === 0) {
			print("No ob item is linked to a GitHub issue. Pair them with 'ob issue link <id> #<n>'.");
			return;
		}
		print(links.map((l) => `ob ${l.id}\t#${l.issue}\t${l.status}\t${l.title}`).join("\n"));
		return;
	}

	if (sub === "link") {
		const itemArg = ctx.args[1];
		const issueArg = ctx.args[2];
		if (!itemArg || !issueArg) throw new UsageError("issue link requires <item-id> <#n|url>");
		// parseIssueArg is pure, so the short-form-vs-URL split happens HERE; only a URL carries a repo.
		const parsed = parseIssueArg(issueArg);
		const res = await ctx.client.issueLink({ item_id: itemArg, number: parsed.number, repo: parsed.repo ?? null });
		if (ctx.mode === "json") print(JSON.stringify({ id: res.id, issue: res.issue, url: res.url }));
		else if (ctx.mode === "quiet") print(res.id);
		else print(`ob ${res.id} <-> issue #${res.issue}  ${res.url}`);
		return;
	}

	if (sub === "unlink") {
		const itemArg = ctx.args[1];
		if (!itemArg) throw new UsageError("issue unlink requires an <item-id>");
		const res = await ctx.client.issueUnlink({ item_id: itemArg });
		if (ctx.mode === "json") {
			print(
				JSON.stringify({
					id: res.id,
					unlinked: res.issue,
					cleared: res.kind ? { kind: res.kind, url: res.url } : null,
				}),
			);
			return;
		}
		if (ctx.mode === "quiet") {
			print(res.id);
			return;
		}
		if (!res.kind) {
			print(`ob ${res.id} carries no reference to clear (nothing changed)`);
			return;
		}
		print(
			res.kind === "issue"
				? `ob ${res.id} no longer linked to issue #${res.issue} (the item and everything attached to it is untouched)`
				: `ob ${res.id} no longer carries its Linear reference (${res.linear_id ?? "no id"} ${res.url}); ` +
						`nothing in Linear was touched, and the item and everything attached to it is untouched`,
		);
		return;
	}

	throw new UsageError(`unknown 'issue' subcommand '${sub}' (list|link|unlink|landed|reconcile|drift)`);
}

/**
 * `ob triage` (375): the inbox as DATA. The render is the same one `cmdTriage` produces locally — the
 * count line, the `id<TAB>title` rows with `·from <origin_repo>` and `- <note>` — because the SERVER
 * computes the snippet with the same truncator, so nothing here reshapes the answer. The whole close of
 * `reject` happens on the server; this client only ever sends clear/reject, never a close.
 */
async function apiTriage(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];

	if (sub === "clear" || sub === "reject") {
		const id = ctx.args[1];
		if (!id) throw new UsageError(`triage ${sub} requires an <id>`);
		// OB-1928: reject is a close on the server, mirror included, so it prints and settles T3 threads as
		// `ob close` does (apiClose).
		if (sub === "reject") {
			emitMove(ctx, id, "closed", await ctx.client.triageReject(id, { owner_yes: ctx.flags["owner-yes"] === true, note: ctx.flags.note, actor: ctx.flags.holder }));
			await settleClosedTicketThreads(ctx, id);
			return;
		}
		const res = await ctx.client.triageClear(id);
		emitId(ctx, res.id, res.ref);
		return;
	}

	if (sub !== undefined) throw new UsageError(`unknown triage subcommand '${sub}'`);

	const res = await ctx.client.triage();
	if (ctx.mode === "json") {
		print(JSON.stringify(res.items, null, 2));
		return;
	}
	if (ctx.mode === "quiet") {
		print(res.items.map((i) => i.id).join("\n"));
		return;
	}

	if (res.items.length === 0) {
		print("Triage inbox is empty.");
		return;
	}

	const lines = [`Triage inbox: ${res.items.length} item(s) awaiting triage`];
	for (const i of res.items) {
		const from = i.origin_repo ? `  ·from ${i.origin_repo}` : "";
		const note = i.note;
		lines.push(`  ${i.id}\t${i.title}${from}${note ? `\t- ${note}` : ""}`);
	}
	print(lines.join("\n"));
}

// --- 416: already-servable commands -------------------------------------------------------------------

async function apiProject(ctx: ApiCtx): Promise<void> {
	if (isIntakeCommand(ctx.args[0])) return intakeCommand(ctx, ctx.args[0]);
	if (ctx.args[0] === "edit" && isRequestRef(ctx.args[1])) return editIntakeCommand(ctx);
	if (ctx.args[0] === "show" || ctx.args[0] === "create") return runProjectIntake(ctx, ctx.client);
	const sub = ctx.args[0];
	if (sub === "add") {
		const name = ctx.args[1];
		if (!name) throw new UsageError("project add requires a <name>");
		const kind = ctx.flags.kind;
		if (!kind) throw new UsageError("project add requires --kind (side, home, admin, learning)");
		const key = str(ctx.flags, "key");
		if (key !== undefined) {
			const problem = keyProblem(key.trim().toUpperCase());
			if (problem) throw new UsageError(problem);
		}
		const icon = str(ctx.flags, "icon");
		const displayName = str(ctx.flags, "display-name");
		const team = str(ctx.flags, "team")?.trim();
		if (!team) throw new UsageError("project add requires --team <team> (see `ob t3 team list`)");
		const res = await usageOn400(ctx.client.projectCreate({
			name,
			kind,
			team,
			remote: str(ctx.flags, "remote") ?? null,
			...(key ? { key } : {}),
			...(icon !== undefined ? { icon: parseProjectLabel("icon", icon) } : {}),
			...(displayName !== undefined ? { display_name: parseProjectLabel("display-name", displayName) } : {}),
		}));
		emitId(ctx, res.project.id);
		return;
	}
	if (sub === "edit") {
		const name = ctx.args[1];
		if (!name) throw new UsageError("project edit requires a <name>");
		const patch = parseProjectPatch({
			remote: str(ctx.flags, "remote"),
			kind: str(ctx.flags, "kind"),
			key: str(ctx.flags, "key"),
			icon: str(ctx.flags, "icon"),
			displayName: str(ctx.flags, "display-name"),
			stage: str(ctx.flags, "stage"),
			status: str(ctx.flags, "status"),
		});
		const res = await ctx.client.projectEdit(name, patch);
		emitId(ctx, res.project.id);
		return;
	}
	// OS-134: `project pause|resume|archive <name>` are `project edit <name> --status paused|active|archived`.
	const aliased = sub !== undefined ? PROJECT_STATUS_ALIASES[sub] : undefined;
	if (aliased) {
		const name = ctx.args[1];
		if (!name) throw new UsageError(`project ${sub} requires a <name>`);
		const res = await ctx.client.projectEdit(name, { status: aliased });
		emitId(ctx, res.project.id);
		return;
	}
	if (sub === "rename") {
		const [, oldName, newName] = ctx.args;
		if (!oldName || !newName) throw new UsageError("project rename requires <old> <new>");
		const res = await ctx.client.projectRename(oldName, { name: newName });
		emitId(ctx, res.project.id);
		return;
	}
	if (sub === "rm") {
		const name = ctx.args[1];
		if (!name) throw new UsageError("project rm requires a <name>");
		const res = await ctx.client.projectRemove(name, ctx.flags.force === true);
		emitId(ctx, res.project.id);
		return;
	}
	// 1803: the repo-private half is files on THIS machine (OmniSlash's `repos/`), so it never crosses the wire.
	if (sub === "rules" || sub === "wire") {
		// OB-2103: only the stage crosses it, one `GET /projects` read.
		await projectRepoPrivate(sub, ctx.args[1], ctx.flags.dir, ctx.mode, async (n) => stageIn((await ctx.client.projects()).projects, n));
		return;
	}
	if (sub === "list" || sub === undefined) {
		const projects = visibleProjects((await ctx.client.projects()).projects, ctx.flags.all === true); // OS-134
		if (ctx.mode === "json") print(JSON.stringify(projects, null, 2));
		else if (ctx.mode === "quiet") print(projects.map((p) => p.id).join("\n"));
		else print(renderProjectList(projects));
		return;
	}
	throw new UsageError(`unknown project subcommand '${sub}' (add|create|show|edit|pause|resume|archive|rename|rm|list|rules|wire)`);
}

/** The `repo_checkouts` setting over the API, parsed: what `ob wiki` reads. */
async function apiCheckouts(ctx: ApiCtx): Promise<Record<string, string>> {
	const res = await ctx.client.config("repo_checkouts");
	return parseJsonMap(res.config.find((c) => c.key === "repo_checkouts")?.value ?? "");
}

/** OB-2006: the wiki pages are files on THIS machine; the project list, items and checkouts come over the API. */
async function apiWiki(ctx: ApiCtx): Promise<void> {
	const w: WikiCtx = {
		args: ctx.args,
		mode: ctx.mode,
		flags: ctx.flags,
		src: {
			projects: async () => (await ctx.client.projects()).projects,
			checkouts: () => apiCheckouts(ctx),
			tasks: async (projectId) =>
				(await ctx.client.items({ project: projectId })).items.map((i) => ({
					id: i.id,
					type: i.type,
					ref: i.ref,
					title: i.title,
					status: i.status,
					priority: i.priority ?? "none",
					closed_at: i.closed_at,
				})),
		},
	};
	await runWiki(w);
	if (w.exit !== undefined) ctx.exit = w.exit;
}

async function apiBrief(ctx: ApiCtx): Promise<void> {
	if (ctx.flags["in-flight"]) {
		const res = await ctx.client.brief({ in_flight: true });
		const b = res.brief as AnyBrief;
		if (ctx.mode === "json") print(JSON.stringify(b, null, 2));
		else if (ctx.mode === "quiet") print(briefQuiet(b));
		else print(renderBrief(b));
		return;
	}
	const arg = ctx.args[0];
	if (!arg) throw new UsageError("brief requires an <id> or --in-flight");
	const res = await ctx.client.brief({ q: arg });
	const b = res.brief as AnyBrief;
	if (ctx.mode === "json") print(JSON.stringify(b, null, 2));
	else if (ctx.mode === "quiet") print(briefQuiet(b));
	else print(renderBrief(b));
}

async function apiLog(ctx: ApiCtx): Promise<void> {
	const first = ctx.args[0];
	if (first === "list") {
		const typeFlag = str(ctx.flags, "type");
		if (typeFlag && !isJournalType(typeFlag)) {
			throw new UsageError(`--type must be one of ${JOURNAL_TYPES.join("|")}`);
		}
		const res = await ctx.client.logList({ type: typeFlag, since: str(ctx.flags, "since") });
		if (ctx.mode === "json") print(JSON.stringify(res.entries, null, 2));
		else if (ctx.mode === "quiet") print(res.entries.map((e) => e.text).join("\n"));
		else print(renderJournalList(res.entries));
		return;
	}
	if (!first) throw new UsageError(`log requires a type (${JOURNAL_TYPES.join("|")}) or 'list'`);
	if (!isJournalType(first)) {
		throw new UsageError(`log type must be one of ${JOURNAL_TYPES.join("|")} (got '${first}')`);
	}
	const text = ctx.args.slice(1).join(" ");
	if (text.length === 0) throw new UsageError(`log ${first} requires a "<text>"`);
	const res = await ctx.client.logCreate({
		type: first,
		text,
		about: str(ctx.flags, "about") ?? null,
		item: str(ctx.flags, "item") ?? null,
	});
	if (ctx.mode === "json") print(JSON.stringify(res.entry));
	else if (ctx.mode !== "quiet") print(renderJournalCapture(res.entry));
}

async function apiDeploy(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "record") {
		const target = str(ctx.flags, "target");
		const host = str(ctx.flags, "host");
		const unit = str(ctx.flags, "unit");
		const sha = str(ctx.flags, "sha");
		const result = str(ctx.flags, "result");
		if (!target || !host || !unit || !sha || !result) {
			throw new UsageError("deploy record requires --target --host --unit --sha --result");
		}
		if (!DEPLOY_RESULTS.includes(result as never)) {
			throw new UsageError(`--result must be one of ${DEPLOY_RESULTS.join("|")}, not '${result}'`);
		}
		const at = str(ctx.flags, "at");
		const res = await ctx.client.deployRecord({
			target,
			host,
			unit,
			sha,
			at: at || undefined,
			result: result as "ok" | "rolled-back" | "refused",
		});
		if (ctx.mode === "json") print(JSON.stringify(res.deploy, null, 2));
		else if (ctx.mode !== "quiet") {
			const d = res.deploy;
			// OB-1926: a write older than the stored row is ignored; the read-back says which one stands.
			print(
				d.sha === sha && d.result === result
					? `recorded ${d.result} for ${d.target} @ ${d.sha.slice(0, 8)}`
					: `ignored: the ${d.target} row is newer (${d.result} @ ${d.sha.slice(0, 8)}, ${d.at})`,
			);
		}
		return;
	}
	if (sub === "run") {
		const pin = ctx.flags.sha;
		if (pin !== undefined && (typeof pin !== "string" || !DEPLOY_SHA_RE.test(pin))) {
			throw new UsageError(`deploy run --sha must be a commit id (7-40 lowercase hex), not '${String(pin)}'`);
		}
		const overSsh = ctx.flags.ssh === true;
		const target = overSsh ? await kickOverSsh(ctx, pin) : (await kickOverApi(ctx, pin)).target;
		if (ctx.mode === "json") print(JSON.stringify({ kicked: true, target, ...(pin === undefined ? {} : { sha: pin }) }));
		else if (ctx.mode !== "quiet") print(`${target} deploy kicked${overSsh ? " over ssh" : ""}${pin === undefined ? "" : `, pinned to ${pin}`}`);
		return;
	}
	if (sub === "smoke") {
		const input = smokeInputFromFlags(ctx.args, ctx.flags as Record<string, unknown>);
		const res = await ctx.client.deploySmokeRecord(input);
		if (ctx.mode === "json") print(JSON.stringify(res.smoke, null, 2));
		else if (ctx.mode !== "quiet") print(renderSmokeRecorded(res.smoke, res.applied));
		return;
	}
	if (sub !== undefined && sub !== "status") {
		throw new UsageError(`unknown deploy subcommand '${sub}' (status|record|run|smoke)`);
	}
	const res = await ctx.client.deploys();
	// A host older than the smoke record sends no `smoke`; it reads as not verified.
	if (ctx.mode === "json") print(JSON.stringify(res.deploys.map((d) => ({ ...d, smoke: d.smoke ?? null })), null, 2));
	else if (ctx.mode === "quiet") print(res.deploys.map((r) => r.target).join("\n"));
	else print(renderDeploys(res.deploys));
}

/**
 * OB-1809: the kick is an API call now. It never falls back to ssh by itself: a kick whose answer was lost may
 * have started, and a second one on top of it is a person's call, made with --ssh after reading the status.
 */
async function kickOverApi(ctx: ApiCtx, pin: string | undefined): Promise<DeployRunResponse> {
	const fallback = `ob deploy run --ssh${pin === undefined ? "" : ` --sha ${pin}`}`;
	try {
		return await ctx.client.deployRun(pin === undefined ? {} : { sha: pin });
	} catch (e) {
		if (!(e instanceof ApiError)) throw e;
		if (e.status === 0 || e.status >= 500) {
			throw new AppError(`${e.message}. The deploy may have started: check ob deploy status first. The last resort if the API is down: ${fallback}`);
		}
		throw e;
	}
}

/** The named last resort for when the API is down, so nothing about it may need the API to answer. Returns the target. */
async function kickOverSsh(ctx: ApiCtx, pin: string | undefined): Promise<string> {
	const host = deploySshHost();
	const target = deployTarget();
	let kicked: boolean;
	try {
		const outcome = await runLiveDeploy({
			list: async () => (await ctx.client.deploys()).deploys,
			record: async (input) => {
				await ctx.client.deployRecord(input);
			},
			ssh: ctx.deploySsh ?? defaultLiveDeploySsh,
			host,
			target,
			sha: pin,
		});
		kicked = outcome.kicked;
	} catch (e) {
		// The API is the usual reason for the last resort: a failed list stops before a refusal could overwrite the target's row.
		throw new AppError(`ssh to ${host} failed; could not record it either: ${(e as Error).message}`);
	}
	if (!kicked) throw new AppError(`ssh to ${host} failed; recorded refused for ${target}`);
	return target;
}

async function apiAlerts(ctx: ApiCtx): Promise<void> {
	if (ctx.args[0] === "snooze") {
		const key = ctx.args[1];
		if (!key) throw new UsageError("alerts snooze requires a <key>");
		const res = await ctx.client.alertsSnooze(key);
		if (ctx.mode === "json") print(JSON.stringify({ snoozed: res.snoozed }, null, 2));
		else if (ctx.mode !== "quiet") print(`snoozed ${res.snoozed}`);
		return;
	}
	if (ctx.flags.notify) {
		throw new UsageError("alerts --notify pushes through Home Assistant with the token on the server: run it there (the omnislash-alerts timer does)");
	}
	const res = await ctx.client.alerts();
	if (ctx.mode === "json") print(JSON.stringify(res.alerts, null, 2));
	else if (ctx.mode === "quiet") print(res.alerts.map((a) => a.key).join("\n"));
	else if (ctx.flags.digest) print(renderAlertDigest(res.alerts));
	else print(renderAlerts(res.alerts));
}

async function apiDoc(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === undefined || sub === "list") {
		emitDocList(ctx, (await ctx.client.docs(str(ctx.flags, "project"))).docs);
		return;
	}
	if (sub === "add") {
		const title = ctx.args.slice(1).join(" ");
		if (title.trim().length === 0) throw new UsageError("doc add requires a <title>");
		const project = str(ctx.flags, "project");
		if (project === undefined) throw new UsageError("doc add requires --project <project>");
		const body = bodyFromFlags(ctx.flags);
		if (body === undefined) throw new UsageError("doc add requires --body <text> or --body-file <file>");
		emitDocWritten(ctx, await ctx.client.docCreate({ title, project, body }));
		return;
	}
	if (sub === "show" || sub === "history" || sub === "set") {
		const id = ctx.args[1];
		if (!id) throw new UsageError(`doc ${sub} requires an <id|ref>`);
		if (sub === "set") {
			emitDocWritten(ctx, await ctx.client.docSet(id, { expect_version: parseExpectVersion(str(ctx.flags, "expect-version")), title: str(ctx.flags, "title"), body: bodyFromFlags(ctx.flags) }));
			return;
		}
		const doc = await ctx.client.doc(id);
		if (sub === "history") emitDocHistory(ctx, doc);
		else emitDoc(ctx, doc, str(ctx.flags, "version") !== undefined ? pickVersion(doc, str(ctx.flags, "version")!) : undefined);
		return;
	}
	throw new UsageError(`unknown doc subcommand '${sub}'. usage: ${DOC_USAGE}`);
}

async function apiDecision(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === undefined || sub === "list") {
		const res = await ctx.client.decisions(str(ctx.flags, "status"));
		if (ctx.mode === "json") print(JSON.stringify(res.decisions, null, 2));
		else if (ctx.mode === "quiet") print(res.decisions.map((i) => i.id).join("\n"));
		else print(renderDecisionList(res.decisions));
		return;
	}
	if (sub === "supersede") {
		const newId = ctx.args[1];
		const oldId = ctx.args[2];
		if (!newId || !oldId) throw new UsageError("decision supersede requires <newId> <oldId>");
		const r = await ctx.client.decisionSupersede({ new_id: newId, old_id: oldId });
		if (ctx.mode === "json") print(JSON.stringify(r, null, 2));
		else if (ctx.mode !== "quiet") print(`${r.newId} (accepted) supersedes ${r.oldId} (superseded)`);
		else print(r.newId);
		return;
	}
	const d = await ctx.client.decision(sub);
	if (ctx.mode === "json") print(JSON.stringify(d, null, 2));
	else if (ctx.mode === "quiet") print(d.id);
	else {
		const lines = [`${d.id}  ${d.title}`, `  status:       ${d.status}`];
		const field = (label: string, key: string) => {
			const v = d.detail?.[key];
			if (v !== null && v !== undefined && v !== "") lines.push(`  ${label.padEnd(12)}${String(v)}`);
		};
		field("context:", "context");
		field("choice:", "choice");
		field("rationale:", "rationale");
		field("alternatives:", "alternatives");
		field("doubt:", "doubt");
		field("undo:", "undo");
		field("decided_at:", "decided_at");
		for (const r of d.references) lines.push(`  references:   ${r.direction === "out" ? "->" : "<-"} ${r.id}`);
		if (d.supersedes.length > 0) lines.push(`  supersedes:   ${d.supersedes.join(" -> ")}`);
		if (d.superseded_by.length > 0) lines.push(`  superseded_by:${" "}${d.superseded_by.join(" -> ")}`);
		print(lines.join("\n"));
	}
}

async function apiLearning(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === undefined || sub === "list") {
		const res = await ctx.client.learnings(str(ctx.flags, "status"));
		if (ctx.mode === "json") print(JSON.stringify(res.learnings, null, 2));
		else if (ctx.mode === "quiet") print(res.learnings.map((r) => r.id).join("\n"));
		else print(renderLearningList(res.learnings));
		return;
	}
	const d = await ctx.client.learning(sub);
	if (ctx.mode === "json") print(JSON.stringify(d, null, 2));
	else if (ctx.mode === "quiet") print(d.id);
	else {
		const lines = [`${d.id}  ${d.title}`, `  status:   ${d.status}`];
		const field = (label: string, key: string) => {
			const v = d.detail?.[key];
			if (v !== null && v !== undefined && v !== "") lines.push(`  ${label.padEnd(9)} ${String(v)}`);
		};
		field("kind:", "kind");
		field("progress:", "progress");
		field("source:", "source");
		field("why:", "why");
		for (const r of d.references) lines.push(`  ref:      ${r.direction === "out" ? "->" : "<-"} ${r.id}`);
		print(lines.join("\n"));
	}
}

async function apiMemory(ctx: ApiCtx): Promise<void> {
	const home = homeClient(ctx);
	await handleMemory(
		ctx.args,
		ctx.mode,
		home
			? async (fact) => {
					const res = await home.createItem({ type: "learning", title: fact });
					return res.id;
				}
			: null,
	);
}

async function apiRoadmap(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === undefined || sub === "list") {
		const res = await ctx.client.roadmaps();
		if (ctx.mode === "json") print(JSON.stringify(res.roadmaps, null, 2));
		else if (ctx.mode === "quiet") print(res.roadmaps.map((r) => r.id).join("\n"));
		else print(renderRoadmapList(res.roadmaps));
		return;
	}
	if (sub === "add") {
		const roadmapId = ctx.args[1];
		const itemId = ctx.args[2];
		const positionArg = ctx.args[3];
		if (!roadmapId || !itemId) throw new UsageError("roadmap add requires <roadmapId> <itemId> [position]");
		let position: number | undefined;
		if (positionArg !== undefined) {
			position = Number(positionArg);
			if (!Number.isInteger(position)) throw new UsageError(`invalid position '${positionArg}'`);
		}
		const res = await ctx.client.roadmapAddMember(roadmapId, { item_id: itemId, position });
		emitId(ctx, res.id, res.ref);
		return;
	}
	const d = await ctx.client.roadmap(sub);
	if (ctx.mode === "json") print(JSON.stringify(d, null, 2));
	else if (ctx.mode === "quiet") print(d.members.map((m) => m.id).join("\n"));
	else {
		const lines = [`${d.id}  ${d.title}`, `  status:      ${d.status}`];
		if (d.target_date) lines.push(`  target:      ${d.target_date}`);
		if (d.source_ref) lines.push(`  source-ref:  ${d.source_ref}`);
		if (d.owner) lines.push(`  owner:       ${d.owner}`);
		lines.push(`  progress:    ${d.progress.done}/${d.progress.total} (${Math.round(d.progress.fraction * 100)}%)`);
		const trackLine =
			d.on_track.verdict === "no_target"
				? "no target date"
				: `${d.on_track.verdict} (elapsed ${Math.round((d.on_track.elapsedFraction ?? 0) * 100)}%)`;
		lines.push(`  on-track:    ${trackLine}`);
		if (d.members.length > 0) {
			lines.push("  members:");
			for (const m of d.members) {
				const marker = m.status === "done" || m.status === "archived" || m.status === "merged" || m.closed_at !== null ? "x" : " ";
				lines.push(`    [${marker}] ${m.id}\t${m.status.padEnd(9)}\t${m.title}`);
			}
		}
		print(lines.join("\n"));
	}
}

async function apiStandup(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "save") {
		const md = (await Bun.stdin.text()).trim();
		if (!md) throw new UsageError("ob standup save reads the standup markdown from stdin");
		const res = await ctx.client.standupSave({ md });
		print(`saved standup for ${res.date}`);
		return;
	}
	if (sub === "set") {
		const md = (await Bun.stdin.text()).trim();
		if (!md) throw new UsageError("ob standup set reads the edited markdown from stdin");
		const res = await ctx.client.standupSet({ md });
		print(`updated standup for ${res.date}`);
		return;
	}
	if (sub === "posted") {
		const res = await ctx.client.standupPosted();
		print(res.posted ? `marked ${res.date} posted` : `no standup for ${res.date}`);
		return;
	}
	if (sub === "latest" || sub === undefined) {
		const res = await ctx.client.standupLatest();
		if (ctx.mode === "json") print(JSON.stringify(res.standup));
		else print(res.standup ? (effectiveText(res.standup) ?? "(empty)") : "no standup yet");
		return;
	}
	throw new UsageError(`unknown standup subcommand '${sub}' (save|set|latest|posted)`);
}

function flagStr(ctx: ApiCtx, key: string): string | undefined {
	return str(ctx.flags, key);
}

async function apiPerson(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "add") {
		const realName = ctx.args[1];
		if (!realName) throw new UsageError('person add requires a "<real name>"');
		const res = await ctx.client.peopleCreate({
			real_name: realName,
			fields: personFieldsFromFlags(ctx.flags as Record<string, unknown>, false),
		});
		if (ctx.mode === "json") print(JSON.stringify({ id: res.person.id, real_name: res.person.real_name }));
		else if (ctx.mode === "quiet") print(String(res.person.id));
		else print(`${res.person.id}\t${personDisplay(res.person)}`);
		return;
	}
	if (sub === "set") {
		const id = Number(ctx.args[1]);
		if (!Number.isInteger(id)) throw new UsageError("person set requires a numeric <id>");
		const res = await ctx.client.peopleSet({
			id,
			fields: personFieldsFromFlags(ctx.flags as Record<string, unknown>, true),
		});
		if (ctx.mode === "json") print(JSON.stringify({ id: res.person.id, real_name: res.person.real_name }));
		else print(`${res.person.id}\t${personDisplay(res.person)}`);
		return;
	}
	if (sub === "list") {
		const res = await ctx.client.people();
		if (ctx.mode === "json") print(JSON.stringify(res.people, null, 2));
		else if (ctx.mode === "quiet") print(res.people.map((r) => r.real_name).join("\n"));
		else print(renderPersonList(res.people));
		return;
	}
	if (sub === "show") {
		const key = ctx.args[1];
		if (!key) throw new UsageError("person show requires an <id>, <handle>, or <name>");
		const res = await ctx.client.peopleShow(key, ctx.flags.reveal === true);
		if (ctx.mode === "json") print(JSON.stringify(res.person, null, 2));
		else print(renderPersonShow(res.person, ctx.flags.reveal === true));
		return;
	}
	if (sub === "rm") {
		const id = Number(ctx.args[1]);
		if (!Number.isInteger(id)) throw new UsageError("person rm requires a numeric <id>");
		await ctx.client.peopleRm({ id });
		if (ctx.mode !== "quiet") print(`removed person ${id}`);
		return;
	}
	throw new UsageError(`unknown person subcommand '${sub ?? ""}' (add|set|list|show|rm)`);
}

async function apiWhois(ctx: ApiCtx): Promise<void> {
	const handle = ctx.args[0];
	if (!handle) throw new UsageError("whois requires a <handle>");
	const res = await ctx.client.whois(handle);
	if (ctx.mode === "json") print(JSON.stringify(redactPerson(res.person), null, 2));
	else if (ctx.mode === "quiet") print(res.person.real_name);
	else print(personDisplay(res.person));
}

/**
 * `ob tournament` (OB-2271) over the API. The command is `runTournament`, the local one; only the backend differs.
 * The match file is read here, on the caller's machine, and sent parsed. A 400 is the caller's error (exit 2)
 * and a 409 the store's refusal (exit 1), exactly as locally.
 */
async function apiTournament(ctx: ApiCtx): Promise<void> {
	const c = ctx.client;
	const be: TournamentBackend = {
		add: async (input) => (await usageOn400(c.tournamentAdd(input))).tournament,
		candidate: async (id, input) => (await usageOn400(c.tournamentCandidate(id, { key: input.key, label: input.label ?? null, images: input.images ? [...input.images] : null, revises: input.revises ?? null }))).candidate,
		record: async (id, match, replace) => (await usageOn400(c.tournamentRecord(id, { match, replace }))).match,
		pick: async (id, candidate, note) => (await usageOn400(c.tournamentPick(id, { candidate, note }))).tournament,
		list: async (repo) => (await usageOn400(c.tournamentList({ repo }))).tournaments,
		show: async (id) => (await usageOn400(c.tournamentShow(id))).tournament,
	};
	await runTournament({ args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode }, be);
}

/**
 * `ob ci main` and `ob github hooks` (OB-2276) over the API. The GitHub reads and the T3 sends happen on the API
 * host, which holds the `github` secret and the notice rows; the command and its printing are the local ones.
 */
function apiCiBackend(ctx: ApiCtx): CiBackend {
	const c = ctx.client;
	return {
		list: async (project) => (await usageOn400(c.ciMain({ project }))).reports,
		notify: async (project) => usageOn400(c.ciMainNotify({ project: project ?? null })),
		hooks: async (apply) => (await usageOn400(c.githubHooks(apply))).rows,
	};
}

async function apiCi(ctx: ApiCtx): Promise<void> {
	const c: CiCtx = { args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode };
	await runCi(c, apiCiBackend(ctx));
	if (c.exit) ctx.exit = c.exit;
}

async function apiGithub(ctx: ApiCtx): Promise<void> {
	const c: CiCtx = { args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode };
	await runGithub(c, apiCiBackend(ctx));
	if (c.exit) ctx.exit = c.exit;
}

/**
 * `ob overnight` (OB-2097) over the API. The command is `runOvernight`, the local one; only the backend differs.
 * A 400 is the caller's error (exit 2) and a 409 the store's refusal (exit 1), exactly as locally.
 */
async function apiOvernight(ctx: ApiCtx): Promise<void> {
	const c = ctx.client;
	const be: OvernightBackend = {
		start: (input) => usageOn400(c.overnightStart(input)),
		decide: async (input) => (await usageOn400(c.overnightDecide(input))).decision,
		summary: async (input) => (await usageOn400(c.overnightSummary(input))).run,
		show: async (input) => (await usageOn400(c.overnightShow(input))).night,
		list: async (input) => (await usageOn400(c.overnightRuns(input))).runs,
		backfill: async (input) => (await usageOn400(c.overnightBackfill({ project: input.project, dry_run: input.dryRun }))).rows,
	};
	await runOvernight({ args: ctx.args, flags: ctx.flags as Record<string, unknown>, mode: ctx.mode }, be);
}

/** `ob night` over the API. The command is `runNight`, the local one; only the backend differs. */
async function apiNight(ctx: ApiCtx): Promise<void> {
	const c = ctx.client;
	const be: NightBackend = {
		read: () => c.night(),
		start: (input) => usageOn400(c.nightStart(input)),
		end: (input) => usageOn400(c.nightEnd(input)),
		// Read here, beside T3, not on the server.
		scheduled: async (until) => (await import("../t3/night.ts")).scheduledBeforeLock(until),
	};
	const nc: NightCtx = { args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode };
	await runNight(nc, be);
	if (nc.exit !== undefined) ctx.exit = nc.exit;
}

/** `ob flake` over the API. The command is `runFlake`, the local one; only the backend differs. */
async function apiFlake(ctx: ApiCtx): Promise<void> {
	const c = ctx.client;
	const be: FlakeBackend = {
		holds: async () => (await c.flakeHolds()).holds,
		hold: async (input) => (await usageOn400(c.flakeHold({ machine: input.machine, aliases: [...input.aliases], reason: input.reason, by: input.by }))).hold,
		lift: (machine) => usageOn400(c.flakeLift({ machine })),
	};
	await runFlake({ args: ctx.args, flags: ctx.flags as unknown as Record<string, unknown>, mode: ctx.mode }, be);
}

async function apiReviewMiss(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "add") {
		const pr = ctx.flags.pr;
		const cls = ctx.flags.class;
		if (!pr) throw new UsageError("review-miss add requires --pr <url>");
		if (!cls) throw new UsageError("review-miss add requires --class <tag>");
		const finding = ctx.args.slice(1).join(" ");
		if (!finding) throw new UsageError('review-miss add requires a "<finding>"');
		const res = await ctx.client.reviewMissAdd({ pr, class: cls, finding, scope: ctx.flags.scope });
		if (ctx.mode === "json") print(JSON.stringify({ class: res.class, scope: res.scope, pr: res.pr }));
		else if (ctx.mode !== "quiet") print(`recorded review_miss: ${res.class} (scope: ${res.scope})`);
		return;
	}
	if (sub === "top") {
		const limit = ctx.flags.limit ? Number(ctx.flags.limit) : 10;
		if (Number.isNaN(limit) || limit < 1) throw new UsageError("--limit must be a positive integer");
		const res = await ctx.client.reviewMissTop({ scope: ctx.flags.scope, limit });
		if (ctx.mode === "json") print(JSON.stringify(res.ranked, null, 2));
		else if (res.ranked.length === 0) {
			if (ctx.mode !== "quiet") print("no review misses recorded");
		} else print(res.ranked.map((r) => `${r.class}\t${r.count}\t${r.last_seen}\tweight=${r.weight.toFixed(3)}`).join("\n"));
		return;
	}
	throw new UsageError(`unknown review-miss subcommand '${sub ?? ""}' (add|top)`);
}

/** OS-170: `ob machine audit` over the API; the same options and rendering as the local command. */
async function apiMachine(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub !== "audit") throw new UsageError(`unknown machine subcommand '${sub ?? ""}' (audit)\n${MACHINE_USAGE}`);
	const opts = machineAuditOptions(ctx.flags);
	const audit = await usageOn400(ctx.client.machineAudit({ since: opts.since, stale_days: opts.staleDays }));
	printMachineAudit(audit, ctx.mode);
}

/** `ob schedule` over the API (OS-310): the jobs live on the server. */
function apiScheduleBackend(ctx: ApiCtx): import("../commands/schedule.ts").ScheduleBackend {
	const { client } = ctx;
	return {
		list: async (all) => (await client.schedules(all)).jobs,
		create: async (input) => (await client.scheduleCreate(input)).job,
		show: (ref, runs) => client.scheduleShow(ref, runs),
		update: async (ref, patch) => (await client.scheduleUpdate(ref, patch)).job,
		run: async (ref) => (await client.scheduleRun(ref)).job,
		delete: async (ref) => (await client.scheduleDelete(ref)).job,
	};
}

async function apiSchedule(ctx: ApiCtx): Promise<void> {
	const { runSchedule } = await import("../commands/schedule.ts");
	await runSchedule(ctx, apiScheduleBackend(ctx));
}

async function apiCursor(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "get") {
		const [, skill, key] = ctx.args;
		if (!skill || !key) throw new UsageError("cursor get requires <skill> <key>");
		const res = await ctx.client.cursorGet(skill, key);
		print(res.value);
		return;
	}
	if (sub === "set") {
		const [, skill, key, ...rest] = ctx.args;
		const value = rest.join(" ");
		if (!skill || !key) throw new UsageError("cursor set requires <skill> <key> <value>");
		const res = await ctx.client.cursorSet({ skill, key, value });
		print(res.value);
		return;
	}
	throw new UsageError("cursor requires get|set");
}

async function apiTestUser(ctx: ApiCtx): Promise<void> {
	const sub = ctx.args[0];
	if (sub === "add") {
		const label = ctx.args[1];
		if (!label) throw new UsageError("test-user add requires a <label>");
		const value = (await Bun.stdin.text()).trim();
		if (!value) {
			throw new UsageError("test-user add: no secret value on stdin (pipe it in, e.g. `pbpaste | ob test-user add <label>`)");
		}
		const res = await ctx.client.testUserCreate({
			label,
			value,
			role: flagStr(ctx, "role") ?? null,
			email: flagStr(ctx, "email") ?? null,
			workspace: flagStr(ctx, "workspace") ?? null,
			env: flagStr(ctx, "env") ?? null,
			secret_ref: flagStr(ctx, "secret-ref") ?? null,
			notes: flagStr(ctx, "notes") ?? null,
		});
		if (ctx.mode === "json") print(JSON.stringify({ id: res.user.id, label: res.user.label, secret_ref: res.user.secret_ref }));
		else if (ctx.mode === "quiet") print(String(res.user.id));
		else print(`${res.user.id}\t${res.user.label}\t(secret stored: ${res.user.secret_ref})`);
		return;
	}
	if (sub === "list") {
		const res = await ctx.client.testUsers({ role: flagStr(ctx, "role"), env: flagStr(ctx, "env") });
		if (ctx.mode === "json") print(JSON.stringify(res.users, null, 2));
		else if (ctx.mode === "quiet") print(res.users.map((r) => r.label).join("\n"));
		else print(res.users.map((r) => `${r.label}\t${r.role ?? ""}\t${r.email ?? ""}\t${r.workspace ?? ""}\t${r.env ?? ""}\tsecret:${r.secret_present ? "yes" : "no"}`).join("\n"));
		return;
	}
	if (sub === "show") {
		const label = ctx.args[1];
		if (!label) throw new UsageError("test-user show requires a <label>");
		const res = await ctx.client.testUserShow(label);
		if (ctx.mode === "json") print(JSON.stringify({ ...res.user, secret_present: res.secret_present, staleness: res.staleness }, null, 2));
		else {
			const lines = [
				`id:            ${res.user.id}`,
				`label:         ${res.user.label}`,
				`role:          ${res.user.role ?? ""}`,
				`email:         ${res.user.email ?? ""}`,
				`workspace:     ${res.user.workspace ?? ""}`,
				`env:           ${res.user.env ?? ""}`,
				`secret_ref:    ${res.user.secret_ref ?? ""}`,
				`secret_present: ${res.secret_present ? "yes" : "no"}`,
				`secret_set_at: ${res.user.secret_set_at ?? "(unknown)"}`,
				`last_used:     ${res.user.last_used ?? ""}`,
				`notes:         ${res.user.notes ?? ""}`,
			];
			if (res.staleness) lines.push(`⚠ ${res.staleness}`);
			print(lines.join("\n"));
		}
		return;
	}
	if (sub === "check") {
		const label = ctx.args[1];
		if (!label) throw new UsageError("test-user check requires a <label>");
		const res = await ctx.client.testUserCheck({ label });
		if (ctx.mode === "json") print(JSON.stringify(res));
		else print(`${res.label}: store secret '${res.secret_ref}' ${res.secret_present ? "present" : "absent"}`);
		return;
	}
	throw new UsageError(`unknown test-user subcommand '${sub ?? ""}' (add|list|show|check)`);
}

async function apiSync(ctx: ApiCtx): Promise<void> {
	const source = ctx.flags.source;
	if (source && source !== "github") throw new UsageError("--source must be github");
	const res = await ctx.client.sync({ source: source as "github" | undefined, since: ctx.flags.since, backfill: ctx.flags.backfill === true });
	if (ctx.mode === "json") print(JSON.stringify(res, null, 2));
	else {
		const g = res.github;
		print(g ? `synced — github: ${g.prs} PRs, ${g.events} events` : "synced");
	}
}

/**
 * The API-mode handler table. Its keys MUST match API_ROUTED_COMMANDS exactly; api-client-353.test.ts
 * asserts that, so a command cannot be declared routed and then have no handler (or the reverse).
 */
export const API_HANDLERS: Record<string, (ctx: ApiCtx) => Promise<void>> = {
	backup: apiBackup,
	db: apiDb,
	cert: apiCert,
	next: apiNext,
	list: apiList,
	show: apiShow,
	search: apiSearch,
	status: apiStatus,
	add: apiAdd,
	link: apiLink,
	edit: apiEdit,
	rm: apiRm,
	today: apiToday,
	order: apiOrder,
	focus: apiFocus,
	note: apiNote,
	tag: apiTag,
	untag: apiUntag,
	"signin": personCommand("signin"),
	"whoami": personCommand("whoami"),
	"signout": personCommand("signout"),
	"review-intake": personCommand("review-intake"),
	release: (ctx) => runRelease(ctx, ctx.client),
	tags: apiTags,
	close: apiClose,
	reopen: apiReopen,
	start: simpleState("start", "start"),
	ready: simpleState("ready", "ready"),
	block: simpleState("block", "block"),
	unblock: simpleState("unblock", "unblock"),
	state: apiState,
	agent: apiAgent,
	agents: apiAgents,
	inflight: apiInflight,
	lease: apiLease,
	ports: apiPorts,
	secret: apiSecret,
	// A shared project's secrets; `run` spawns the child HERE with them in its environment.
	env: apiEnv,
	cloudflare: apiCloudflare,
	creds: apiCreds,
	config: apiConfig,
	// 169 + 389: `issue` is SPLIT -- list/link/unlink/reconcile are the store (and GitHub cred);
	// landed/drift take pairing from the API and run git HERE.
	issue: apiIssue,
	triage: apiTriage,
	// 360: `spinoff` is SPLIT -- the queue is served, the launch happens on this machine.
	spinoff: apiSpinoff,
	// 1120: `t3` is SPLIT -- doctor/login run here, the architect's thread is opened here, its row is served.
	t3: apiT3,
	role: apiRole,
	send: apiSend,
	inbox: apiInbox,
	project: apiProject,
	wiki: apiWiki,
	brief: apiBrief,
	log: apiLog,
	jobs: apiJobs,
	deploy: apiDeploy,
	alerts: apiAlerts,
	decision: apiDecision,
	plan: ctx => cmdPlan(ctx, ctx.client.plans()),
	staff: (ctx) => runStaff(ctx, ctx.client.staff()),
	capability: (ctx) => runCapability(ctx, ctx.client),
	doc: apiDoc,
	learning: apiLearning,
	memory: apiMemory,
	roadmap: apiRoadmap,
	standup: apiStandup,
	person: apiPerson,
	whois: apiWhois,
	tournament: apiTournament,
	// OB-2276: CI on main and the GitHub hooks; the host reads GitHub and tells the threads.
	ci: apiCi,
	github: apiGithub,
	// OB-2097: the overnight decision log, the same command as locally over an HTTP backend.
	overnight: apiOvernight,
	"review-miss": apiReviewMiss,
	machine: apiMachine,
	schedule: apiSchedule,
	// The good-night lock, the same command as locally over an HTTP backend.
	night: apiNight,
	flake: apiFlake,
	review: apiReview,
	cursor: apiCursor,
	"test-user": apiTestUser,
	sync: apiSync,
};
