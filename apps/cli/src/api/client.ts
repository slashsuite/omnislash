// ob 353: the HTTP transport, and the one place a bearer token is ever attached to a request.
//
// Every path, the prefix, the header name and the error envelope come from ob 352's shared contract, so
// this file cannot drift from the server by so much as a spelling. The token goes in the Authorization
// header and nowhere else -- not in the url, not in a query parameter, not in argv, and not in any message
// this module produces. `redactToken` is the backstop for the last of those: a transport error from fetch
// can carry the request back with it, so every error text goes through it before it reaches stderr.
import { grantId, type staffAdmin } from "../staff-admin.ts";
import type { CapabilityInput, capabilityWrites, listCapabilities, showCapability } from "../capabilities.ts";
import { closeSync, openSync, renameSync, rmSync } from "node:fs";
import { AppError, UsageError } from "../errors.ts";
import { CallTimeoutError, timeoutFromEnv, withDeadline } from "../deadline.ts";
import { resolveAccessCredentials } from "./config.ts";
import type { DispatchUsage } from "../usage-gate.ts";
import { ensureClaimScope } from "../../../../platform/cli-coord/src/build-scope.ts";
import type { SpinoffLive } from "../../../../platform/cli-coord/src/spinoff-live.ts";
import {
	OB_API_AUTH_HEADER,
	OB_API_PREFIX,
	apiTimeoutFor,
	describeRoutes,
	type AcquireLeaseRequest,
	type AcquireLeaseResponse,
	type AgentActiveQuery,
	type AgentActiveResponse,
	type HostJobRequest,
	type HostJobResponse,
	type HostJobsResponse,
	type AgentRequest,
	type AgentResponse,
	type AgentsResetRequest,
	type AgentsResetResponse,
	type AgentsResponse,
	type CreateItemRequest,
	type CreateItemResponse,
	type CredsCheckRequest,
	type CredsCheckResponse,
	type CredsResponse,
	type ItemResponse,
	type ItemsQuery,
	type ItemsResponse,
	type LeasesResponse,
	type SweepLeasesResponse,
	type NextResponse,
	type NoteRequest,
	type NoteResponse,
	type ObApiErrorBody,
	type ReadSecretRequest,
	type ReadSecretResponse,
	type ReleaseLeaseResponse,
	type RemoveSecretRequest,
	type RemoveSecretResponse,
	type SearchResponse,
	type SecretsResponse,
	type ProjectSecretReadResponse,
	type ProjectSecretRemoveResponse,
	type ProjectSecretsResponse,
	type ProjectSecretWriteResponse,
	type SetSecretRequest,
	type SetSecretResponse,
  type ClaimSpinoffRequest,
  type ClaimSpinoffResponse,
  type CleanupGuardRequest,
  type CleanupGuardResponse,
  type ConfigResponse,
  type ConfigSetRequest,
  type ConfigSetResponse,
  type EnqueueSpinoffRequest,
  type SpinoffCheckRequest,
  type SpinoffCheckResponse,
	type EnqueueSpinoffResponse,
	type DeleteItemResponse,
	type EditItemRequest,
	type EditItemResponse,
	type FocusRequest,
	type FocusResponse,
	type GithubIssuesResponse,
	type GoogleAuthUrlRequest,
	type GoogleAuthUrlResponse,
	type ItemLinkRequest,
	type ItemLinkResponse,
	type IssueLinkRequest,
	type IssueLinkResponse,
	type IssuePairingResponse,
	type IssueReconcileResponse,
	type IssuesResponse,
	type IssueUnlinkRequest,
	type IssueUnlinkResponse,
	type TodayRequest,
	type OrderRequest,
	type OrderResponse,
	type TodayResponse,
	type LandSpinoffRequest,
	type LandSpinoffResponse,
	type RecordSpinoffTokensRequest,
	type RecordSpinoffTokensResponse,
	type ReadySpinoffRequest,
	type SendBackSpinoffRequest,
	type SendBackSpinoffResponse,
	type ReopenSpinoffRequest,
	type ReopenSpinoffResponse,
	type ResumeSpinoffRequest,
	type ResumeSpinoffResponse,
	type SpinoffVerdictRequest,
	type SpinoffVerdictResponse,
	type SpinoffPhaseRequest,
	type SpinoffPhaseResponse,
	type SpinoffNoteErrorRequest,
	type SpinoffNoteErrorResponse,
	type SpinoffTrialRequest,
	type SpinoffTrialResponse,
	type ReadySpinoffResponse,
	type LaunchableRequest,
	type LaunchableResponse,
	type ReclaimSpinoffsResponse,
	type SpinoffConfigResponse,
type SpinoffsQuery,
  type SpinoffsResponse,
  type SpinoffServingRequest,
  type SpinoffPlannedFilesRequest,
  type SpinoffPlannedFilesResponse,
  type SpinoffOverlapRequest,
  type SpinoffOverlapResponse,
  type StampSpinoffRequest,
  type StampSpinoffResponse,
  type TriageActionResponse,
  type TriageResponse,
  type WhatsappRecentResponse,
  type WhatsappThreadQuery,
  type WhatsappThreadResponse,
  type WhatsappSendRequest,
  type WhatsappSendResponse,
  type WhatsappPrefRequest,
  type WhatsappPrefResponse,
  type WhatsappPrefChatsResponse,
  type DeployRunRequest,
  type DeployRunResponse,
  type WhatsappSearchResponse,
  type GmailSearchResponse,
  type GmailListResponse,
  type GmailSyncRequest,
  type GmailSyncResponse,
  type GmailDraftCreateRequest,
  type GmailDraftDeleteResponse,
  type GmailDraftEditRequest,
  type GmailDraftListResponse,
  type GmailDraftResponse,
  type GmailSendDraftRequest,
  type GmailSendDraftResponse,
  type GmailMessageResponse,
  type GmailAttachmentsResponse,
  type CalSyncRequest,
  type CalSyncResponse,
  type AgendaResponse,
  type ProjectsResponse,
  type ProjectCreateRequest,
  type ProjectCreateResponse,
  type ProjectEditRequest,
  type ProjectEditResponse,
  type ProjectRemoveResponse,
  type TeamsResponse,
  type TeamResponse,
  type TeamCreateRequest,
  type TeamEditRequest,
  type TeamJoinResponse,
  type TeamMoveResponse,
  type TeamLeaveResponse,
  type TeamRemoveResponse,
  type RoleRunMarkRequest,
  type RoleRunResponse,
  type RoleRunsResponse,
  type RoleRunUpdateRequest,
  type RoleBriefResponse,
  type RoleTickResponse,
  type DependencyReleaseResponse,
  type StaleBuilderRequest,
  type StaleBuilderResponse,
  type RoleNoteRequest,
  type RoleActivityResponse,
  type RoleIdleRequest,
  type RoleIdleResponse,
  type RoleStepAddRequest,
  type RoleStepResponse,
  type RoleStepsResponse,
  type RoleStepUpdateRequest,
  type RoleMessageRequest,
  type RoleMessageResponse,
  type RoleMessagesResponse,
  type ProjectRenameRequest,
  type ProjectRenameResponse,
  type BriefResponse,
  type LogListResponse,
  type LogCreateRequest,
  type LogCreateResponse,
  type JobsResponse,
  type DeploysResponse,
  type DeployRecordRequest,
  type DeploySmokeRecordRequest,
  type DeploySmokeRecordResponse,
  type DeployRecordResponse,
  type AlertsResponse,
  type AlertSnoozeResponse,
  type DecisionsResponse,
  type DocCreateRequest,
  type DocResponse,
  type DocSetRequest,
  type DocsResponse,
  type DecisionShowResponse,
  type DecisionSupersedeRequest,
  type DecisionSupersedeResponse,
  type LearningsResponse,
  type LearningShowResponse,
  type RoadmapsResponse,
  type RoadmapShowResponse,
  type RoadmapAddMemberRequest,
  type RoadmapAddMemberResponse,
  type StandupLatestResponse,
  type StandupWriteRequest,
  type StandupWriteResponse,
  type StandupPostedResponse,
  type SlackUnreadResponse,
  type PeopleResponse,
  type PersonCreateRequest,
  type PersonCreateResponse,
  type PersonShowResponse,
  type PersonSetRequest,
  type PersonSetResponse,
  type PersonRmRequest,
  type PersonRmResponse,
  type WhoisResponse,
  type CiMainResponse,
  type CiMainNotifyResponse,
  type GithubHooksResponse,
  type TournamentListResponse,
  type TournamentResponse,
  type TournamentViewResponse,
  type TournamentAddRequest,
  type TournamentCandidateRequest,
  type TournamentCandidateResponse,
  type TournamentRecordRequest,
  type TournamentMatchResponse,
  type TournamentPickRequest,
  type OvernightDecideRequest,
  type OvernightDecisionResponse,
  type OvernightNightResponse,
  type OvernightRunResponse,
  type OvernightRunsResponse,
  type OvernightBackfillRequest,
  type OvernightBackfillResponse,
  type OvernightShowRequest,
  type OvernightStartRequest,
  type OvernightStartResponse,
  type OvernightSummaryRequest,
  type ReviewMissAddRequest,
  type ReviewMissAddResponse,
  type ReviewMissTopResponse,
  type MachineAuditResponse,
  type ScheduleCreateRequest,
  type ScheduleResponse,
  type ScheduleShowResponse,
  type ScheduleTickRequest,
  type ScheduleTickResponse,
  type NightEndRequest,
  type NightEndResponse,
  type NightResponse,
  type NightStartRequest,
  type FlakeHoldRequest,
  type FlakeHoldResponse,
  type FlakeHoldsResponse,
  type FlakeLiftRequest,
  type FlakeLiftResponse,
  type NightStartResponse,
  type ScheduleRunFinishRequest,
  type ScheduleRunFinishResponse,
  type SchedulesResponse,
  type ScheduleUpdateRequest,
  type CursorGetResponse,
  type CursorSetRequest,
  type CursorSetResponse,
  type TestUsersResponse,
  type TestUserCreateRequest,
  type TestUserCreateResponse,
  type TestUserShowResponse,
  type TestUserCheckRequest,
  type TestUserCheckResponse,
  type SyncRequest,
  type SyncResponse,
	type StateRequest,
	type StateResponse,
	type StatusResponse,
	type TagsRequest,
	type TagsResponse,
	type RegisterFilter,
	type ReleaseShowResponse, type PackageSnapshotsResponse, type PackageSnapshotResponse, type PackageComparisonResponse,
	type RequestReleaseResponse,
	type ReleaseRegisterResponse,
	type TagCountsResponse,
	type TrackerMoveRequest,
	type TriageRejectRequest,
	type TrackerMoveResponse,
	ROLE_CLIENT_LEVEL,
} from "./contract.ts";

export interface ApiRequest {
	method: string;
	url: string;
	headers: Record<string, string>;
	body?: string;
	/** Aborted when the client's deadline passes (1616), so a real transport tears the socket down. */
	signal?: AbortSignal;
}

export interface ApiRawResponse {
	status: number;
	body: string;
}

/**
 * The seam every test injects. The default is fetch; a test hands a function that returns canned bodies,
 * so the suite reaches no network at all and a command that should never reach HTTP can be PROVEN not to.
 */
export type ApiTransport = (req: ApiRequest) => Promise<ApiRawResponse>;

export class ApiError extends AppError {
	readonly status: number;
	readonly code: string | null;
	/**
	 * True when the request never got a response at all: refused, reset, DNS (OB-2157). A deploy restart of
	 * omnislash-web refuses connections for a few seconds, and a waiting lease treats that as "not yet".
	 * False for a call timeout and for every HTTP status.
	 */
	readonly unreachable: boolean;
	/** Why the other end stopped sending partway through a download. Null for every other failure, a full disk here included. */
	readonly cutOff: string | null;
	constructor(message: string, status: number, opts: { code?: string | null; unreachable?: boolean; cutOff?: string | null } = {}) {
		super(message);
		this.status = status;
		this.code = opts.code ?? null;
		this.unreachable = opts.unreachable ?? false;
		this.cutOff = opts.cutOff ?? null;
	}
}
/**
 * The API gave no answer: unreachable, or a call that timed out (status 0). Either may clear on the next
 * try, so a waiting lease keeps waiting on it; an HTTP status is an answer and is never transient here.
 */
export function isApiTransient(err: unknown): boolean {
	return err instanceof ApiError && (err.unreachable || err.status === 0);
}

/**
 * The server maps a UsageError to a 400 `invalid_request`, so anything the API answered with that code was
 * a usage error on the server, which exits 2 there, not 1. A client keeps its exit codes across the hop
 * (OB-1807): a 400 comes back as the UsageError it was, and a 409 (a refusal) stays the AppError it was.
 */
export async function usageOn400<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) throw new UsageError(e.message);
    throw e;
  }
}

/** Strip a token out of any text before it is printed, however it got in there. */
export function redactToken(text: string, token: string): string {
	return redactSecrets(text, [token]);
}

/**
 * Strip every given credential out of any text before it is printed (357).
 *
 * The bearer token was the only one of these until secrets started crossing the wire. Now `ob secret set`
 * puts a plaintext VALUE in a request body, and a transport error, a proxy's error page or a 500 echoed
 * back can carry a request back with it -- so the value has to be scrubbed on exactly the same paths the
 * token already is. Everything in `ApiClient.call` that builds a message goes through here.
 */
export function redactSecrets(text: string, values: readonly string[]): string {
	let out = text;
	for (const value of values) {
		if (!value) continue;
		out = out.split(value).join("<redacted>");
	}
	return out;
}

/**
 * How long one API call may take before the client gives up and names it (1616). Longer than the server's own
 * request deadline (API_REQUEST_TIMEOUT_MS), so a slow store answers with the server's named 504 first and
 * this only fires when the server itself never answers. `OB_API_TIMEOUT_MS` overrides it.
 */
const API_CLIENT_TIMEOUT_MS = 150_000;

export interface ApiClientOptions {
	base: string;
	token: string;
	/**
	 * The Cloudflare Access pair to send. Undefined reads the machine-wide pair (config.ts); null sends none, which is
	 * what a team server named in servers.jsonc without an `access_file` gets.
	 */
	access?: { id: string; secret: string } | null | undefined;
	transport?: ApiTransport | undefined;
	/** Per-call deadline in ms (1616). Default `OB_API_TIMEOUT_MS`, else API_CLIENT_TIMEOUT_MS. */
	timeoutMs?: number | undefined;
	/** OB-1808: the byte-stream seam for file downloads. Default fetch. */
	download?: ApiDownload | undefined;
	/** OB-2160: the short-outage retry. Defaults: `OB_API_RETRY_MS` (else 30s), a real sleep, Date.now, stderr. */
	retry?: Partial<ApiRetry> | undefined;
}

/**
 * OB-2160: every live deploy restarts omnislash-web, and for that moment the port refuses connections. A command
 * that hits it waits the blip out instead of failing: a refused connection never reached the server, so it is
 * retried for every method; a reset may have reached it, so only a GET retries one; a timeout never retries
 * (the server took the request). Backoff 0.5s doubling to 4s, for at most `totalMs` in all.
 */
export interface ApiRetry {
	/** Total time a call may spend retrying. 0 turns the retry off (the old fail-fast). */
	totalMs: number;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
	/** The one stderr line a client prints when it first starts retrying. */
	warn: (line: string) => void;
}

const API_RETRY_ENV = "OB_API_RETRY_MS";
export const API_RETRY_DEFAULT_MS = 30_000;
const RETRY_FIRST_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 4_000;

/** `OB_API_RETRY_MS`: a non-negative integer (0 = off), anything else is the default. */
export function retryMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env[API_RETRY_ENV];
	if (raw === undefined || raw.trim() === "") return API_RETRY_DEFAULT_MS;
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : API_RETRY_DEFAULT_MS;
}

function errorCode(err: unknown): string | undefined {
	const code = (err as { code?: unknown } | null)?.code;
	return typeof code === "string" ? code : undefined;
}

/**
 * The connection was refused: nothing was sent. Bun's fetch can report it as `code: "ConnectionRefused"` or as
 * `ECONNREFUSED` (CI saw the second, OB-2291); both mean refused, and the closed-port fetch in
 * api-retry-2160.test.ts pins that the code is one of the two.
 */
export function isConnectionRefused(err: unknown): boolean {
	const code = errorCode(err);
	return code === "ConnectionRefused" || code === "ECONNREFUSED";
}

/** The connection dropped mid-request: the server may have seen it. Bun reports `ECONNRESET`. */
export function isConnectionReset(err: unknown): boolean {
	const code = errorCode(err);
	return code === "ECONNRESET" || code === "ConnectionClosed" || code === "EPIPE";
}

/** OB-1808: a file comes back as bytes, which the text transport would corrupt. Tests hand a canned Response. */
export type ApiDownload = (req: ApiRequest) => Promise<Response>;

function fetchTransport(): ApiTransport {
	return async (req) => {
		const res = await fetch(req.url, {
			method: req.method,
			redirect: req.headers["x-ob-session"] || req.url.endsWith("/person/poll") ? "error" : "follow",
			headers: req.headers,
			body: req.body ?? null,
			signal: req.signal ?? null,
		});
		return { status: res.status, body: await res.text() };
	};
}

type QueryValue = string | number | boolean | undefined | null;

/** The tick's usage lines as one query value. Pure. */
function usageParam(usage: DispatchUsage | undefined): string | undefined {
	if (usage?.criticalOnly) return "critical";
	if (usage?.paceAhead) return "pace";
	return undefined;
}

function queryString(params: Record<string, QueryValue>): string {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		search.set(key, String(value));
	}
	const rendered = search.toString();
	return rendered ? `?${rendered}` : "";
}

function packagePath(id: string, single: boolean) {
	const match = /^([A-Z][A-Z0-9]*-\d+)\/(R\d+)(?:\/S-([1-9]\d*))?$/.exec(id);
	if (!match || Boolean(match[3]) !== single) throw new AppError(`no ${single ? "snapshot" : "release"} '${id}'`);
	return `/releases/${match[1]}/${match[2]}/snapshots` + (single ? "/" + match[3] : "");
}

export const path = {
	next: "/next",
	items: "/items",
	item: (id: string) => `/items/${encodeURIComponent(id)}`,
	close: (id: string) => `/items/${encodeURIComponent(id)}/close`,
	reopen: (id: string) => `/items/${encodeURIComponent(id)}/reopen`,
	state: (id: string) => `/items/${encodeURIComponent(id)}/state`,
	notes: (id: string) => `/items/${encodeURIComponent(id)}/notes`,
	tags: (id: string) => `/items/${encodeURIComponent(id)}/tags`,
	links: (id: string) => `/items/${encodeURIComponent(id)}/links`,
	edit: (id: string) => `/items/${encodeURIComponent(id)}/edit`,
	order: (id: string) => `/items/${encodeURIComponent(id)}/order`,
	today: "/today",
	focus: "/focus",
	search: "/search",
	releases: "/releases",
	tagCounts: "/tags",
	status: "/status",
	agents: "/agents",
	agentsReset: "/agents/reset",
	agentActive: "/agents/active",
	leases: "/leases",
	lease: (resource: string) => `/leases/${encodeURIComponent(resource)}`,
	leasesSweep: "/leases/sweep",
	// 357: no `:name` anywhere below. A secret's NAME travels in a POST body so it stays out of access
	// logs, and there is nothing to percent-encode, which is the ob 352 malformed-escape class gone too.
	secrets: "/secrets",
	secretRead: "/secrets/read",
	secretRemove: "/secrets/remove",
  creds: "/creds",
  credsCheck: "/creds/check",
  config: "/config",
  // 1305: the hosted Google auth half. Server-side state mint; the client just prints the URL.
  googleAuthUrl: "/google/auth-url",
	issues: "/issues",
	issueLink: "/issues/link",
	issueUnlink: "/issues/unlink",
	issuePairing: "/issues/pairing",
	issueGithub: "/issues/github",
	issueReconcile: "/issues/reconcile",
	triage: "/triage",
	triageClear: (id: string) => `/triage/${encodeURIComponent(id)}/clear`,
	triageReject: (id: string) => `/triage/${encodeURIComponent(id)}/reject`,
	whatsappSearch: "/whatsapp/search",
	whatsappRecent: "/whatsapp/recent",
	whatsappThread: "/whatsapp/thread",
	whatsappSend: "/whatsapp/send",
	whatsappPrefs: "/whatsapp/prefs",
	gmailSearch: "/gmail/search",
	gmailList: "/gmail/list",
	gmailSync: "/gmail/sync",
	gmailMessage: (id: string) => `/gmail/messages/${encodeURIComponent(id)}`,
	gmailAttachments: (id: string) => `/gmail/messages/${encodeURIComponent(id)}/attachments`,
	gmailDrafts: "/gmail/drafts",
	gmailDraft: (id: string) => `/gmail/drafts/${encodeURIComponent(id)}`,
	gmailEditDraft: (id: string) => `/gmail/drafts/${encodeURIComponent(id)}/edit`,
	gmailSendDraft: (id: string) => `/gmail/drafts/${encodeURIComponent(id)}/send`,
	calAgenda: "/cal/agenda",
	calSync: "/cal/sync",
	projects: "/projects",
	teams: "/teams",
	brief: "/brief",
	log: "/log",
	jobs: "/jobs",
	deploys: "/deploys",
	deployRun: "/deploys/run",
	deploySmoke: "/deploys/smoke",
	alerts: "/alerts",
	alertsSnooze: "/alerts/snooze",
	docs: "/docs",
	doc: (id: string) => `/docs/${encodeURIComponent(id)}`,
	docSet: (id: string) => `/docs/${encodeURIComponent(id)}/set`,
	decisions: "/decisions",
	decision: (id: string) => `/decisions/${encodeURIComponent(id)}`,
	decisionSupersede: "/decisions/supersede",
	learnings: "/learnings",
	learning: (id: string) => `/learnings/${encodeURIComponent(id)}`,
	roadmaps: "/roadmaps",
	roadmap: (id: string) => `/roadmaps/${encodeURIComponent(id)}`,
	roadmapMembers: (id: string) => `/roadmaps/${encodeURIComponent(id)}/members`,
	standupLatest: "/standup/latest",
	standupSave: "/standup/save",
	standupSet: "/standup/set",
	standupPosted: "/standup/posted",
	slackUnread: "/slack/unread",
	people: "/people",
	peopleShow: "/people/show",
	peopleSet: "/people/set",
	peopleRm: "/people/rm",
	whois: "/whois",
	// OB-2271: persona tournaments.
	tournaments: "/tournaments",
	// OB-2276: CI on main and the GitHub hooks.
	ciMain: "/ci/main",
	ciMainNotify: "/ci/main/notify",
	githubHooks: "/github/hooks",
	// OB-2097: the overnight decision log.
	overnightStart: "/overnight/start",
	overnightDecide: "/overnight/decide",
	overnightSummary: "/overnight/summary",
	overnightShow: "/overnight/show",
	overnightRuns: "/overnight/runs",
	overnightBackfill: "/overnight/backfill",
	reviewMisses: "/review-misses",
	reviewMissesTop: "/review-misses/top",
	machineAudit: "/machine/audit",
	schedules: "/schedules",
	night: "/night",
	flakeHolds: "/flake/holds",
	flakeHold: "/flake/hold",
	flakeLift: "/flake/lift",
	cursors: "/cursors",
	testUsers: "/test-users",
	testUsersShow: "/test-users/show",
	testUsersCheck: "/test-users/check",
	sync: "/sync",
	// 360: the spinoff queue. No `:id` anywhere -- a row id, a holder and a branch travel in POST bodies,
	// for the same reason a secret's name does: a path is logged in places a body is not.
	spinoffs: "/spinoffs",
	spinoffServing: "/spinoffs/serving",
	spinoffCheck: "/spinoffs/check",
	spinoffPlannedFiles: "/spinoffs/planned-files",
	spinoffOverlap: "/spinoffs/overlap",
	spinoffConfig: "/spinoffs/config",
	spinoffLive: "/spinoffs/live",
	spinoffLaunchable: "/spinoffs/launchable",
	spinoffClaim: "/spinoffs/claim",
	spinoffStamp: "/spinoffs/stamp",
	spinoffLand: "/spinoffs/land",
	spinoffTokens: "/spinoffs/tokens",
	spinoffReady: "/spinoffs/ready",
	spinoffSendBack: "/spinoffs/sendback",
	spinoffReopen: "/spinoffs/reopen",
	spinoffResume: "/spinoffs/resume",
	spinoffVerdict: "/spinoffs/verdict",
	spinoffPhase: "/spinoffs/phase",
	spinoffNoteError: "/spinoffs/note-error",
	spinoffTrial: "/spinoffs/trial",
	spinoffReclaim: "/spinoffs/reclaim",
	spinoffCleanupGuard: "/spinoffs/cleanup-guard",
	hostJobs: "/host-jobs",
};

export class ApiClient {
	readonly base: string;
	private readonly token: string;
	private readonly access: { id: string; secret: string } | null | undefined;
	private readonly transport: ApiTransport;
	private readonly timeoutMs: number;
	private readonly downloader: ApiDownload;
	private readonly retry: ApiRetry;
	private warnedRetry = false;

	constructor(options: ApiClientOptions) {
		this.base = options.base;
		this.token = options.token;
		this.access = options.access;
		this.transport = options.transport ?? fetchTransport();
		this.downloader = options.download ?? ((req) => fetch(req.url, { method: req.method, headers: req.headers, signal: req.signal ?? null }));
		this.timeoutMs = options.timeoutMs ?? timeoutFromEnv("OB_API_TIMEOUT_MS", API_CLIENT_TIMEOUT_MS);
		this.retry = {
			totalMs: options.retry?.totalMs ?? retryMsFromEnv(),
			sleep: options.retry?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
			now: options.retry?.now ?? Date.now,
			warn: options.retry?.warn ?? ((line) => process.stderr.write(`${line}\n`)),
		};
	}

	/**
	 * Run one attempt, and again while it fails with a connection the server never took (OB-2160). `resets` says
	 * whether a reset is safe to retry too (a GET). Anything else, a timeout included, is thrown at once, and the
	 * last error is thrown as it was when the budget runs out.
	 */
	private async retrying<T>(attempt: () => Promise<T>, resets: boolean, base: string): Promise<T> {
		const { totalMs, sleep, now, warn } = this.retry;
		const start = now();
		let delay = RETRY_FIRST_DELAY_MS;
		for (;;) {
			try {
				return await attempt();
			} catch (err) {
				if (err instanceof CallTimeoutError) throw err;
				const retryable = isConnectionRefused(err) || (resets && isConnectionReset(err));
				const left = totalMs - (now() - start);
				if (!retryable || left <= 0) throw err;
				if (!this.warnedRetry) {
					this.warnedRetry = true;
					const what = isConnectionRefused(err) ? "refused the connection" : "dropped the connection";
					warn(`ob API at ${base} ${what}, retrying for up to ${Math.round(totalMs / 1000)}s (a deploy restarts it)`);
				}
				await sleep(Math.min(delay, left));
				delay = Math.min(delay * 2, RETRY_MAX_DELAY_MS);
			}
		}
	}

	/**
	 * @param redact credential values carried in THIS request's body (357), scrubbed out of every message
	 * this method can produce. The bearer token is always in the list; a `secret set` adds its value.
	 */
	private async call<T>(method: string, route: string, body?: unknown, redact: readonly string[] = [], session?: string): Promise<T> {
		const secrets = [this.token, ...redact];
		const scrub = (text: string): string => redactSecrets(text, secrets);
		const base = this.base;
		const url = `${base}${OB_API_PREFIX}${route}`;
		const headers: Record<string, string> = { ...this.authHeaders(), Accept: "application/json" };
		if (session) headers["x-ob-session"] = session;
		if (body !== undefined) headers["Content-Type"] = "application/json";
		let res: ApiRawResponse;
		try {
			res = await this.retrying(() => {
				// A fresh controller per attempt: an aborted one would cancel the retry before it was sent.
				const abort = new AbortController();
				return withDeadline(
					`${method} ${route}`,
					apiTimeoutFor(route, this.timeoutMs),
					() =>
						this.transport({
							method,
							url,
							headers,
							signal: abort.signal,
							...(body === undefined ? {} : { body: JSON.stringify(body) }),
						}),
					() => abort.abort(),
				);
			}, method === "GET", base);
		} catch (err) {
			// A hang is not "could not reach": the host took the request and never answered (1616). Say which
			// call and for how long, so the journal line is the diagnosis.
			if (err instanceof CallTimeoutError) {
				throw new ApiError(
					scrub(`the ob API at ${base} did not answer ${err.call} within ${err.ms}ms (timed out, not unreachable)`),
					0,
				);
			}
			// "could not reach the host" and "it ran and failed" need opposite reactions, so they are never
			// reported as the same thing -- the same rule the deleted ssh split had for a failed connection.
			throw new ApiError(
				[
					`could not reach the ob API at ${base}: ${scrub((err as Error).message)}`,
					`  ob has no local database path to fall back to (map decision D2), so this is the whole answer, not a degraded one.`,
				].join("\n"),
				0,
				{ unreachable: true },
			);
		}
		let code: string | null = null;
		if (res.status >= 400) {
			try {
				const value = JSON.parse(res.body)?.error?.code;
				if (typeof value === "string") code = value;
			} catch { /* plain HTTP error */ }
		}
		// A 403 that names its reason (a scoped token refused a route, a thread or a row) is passed through as
		// the server wrote it: the fix is in that message, not in the token.
		if (res.status === 403 && this.serverMessage(res) !== null) {
			throw new ApiError(scrub(this.explain(res, base)), res.status, { code });
		}
		if (res.status === 401 || res.status === 403) {
			throw new ApiError(
				[
					`the ob API at ${base} rejected this token (HTTP ${res.status}).`,
					`  the server compares it against ITS OWN token file; re-copy or rotate it from the API host.`,
				].join("\n"),
				res.status, { code },
			);
		}
		if (res.status < 200 || res.status >= 300) {
			throw new ApiError(scrub(this.explain(res, base)), res.status, { code });
		}
		if (!res.body.trim()) return undefined as T;
		try {
			return JSON.parse(res.body) as T;
		} catch {
			throw new ApiError(
				`the ob API at ${base} answered ${res.status} with a body that is not JSON (${res.body.length} bytes)`,
				res.status,
			);
		}
	}

	person<T>(action: "whoami" | "signout" | "review-intake" | "edit-intake" | "intake" | "process" | "scoping" | "solo", session: string, body?: unknown) {
		return this.call<T>("POST", "/person/" + action, body, [session], session);
	}

	private authHeaders(): Record<string, string> {
		const headers: Record<string, string> = { [OB_API_AUTH_HEADER]: `Bearer ${this.token}` };
		// Cloudflare Access (ob 354) gates the tunnel in front of the API and needs its own pair. Absent
		// on the LAN, where there is no Access to satisfy, so this is additive rather than a second mode.
		const access = this.access === undefined ? resolveAccessCredentials() : this.access;
		if (access) {
			headers["CF-Access-Client-Id"] = access.id;
			headers["CF-Access-Client-Secret"] = access.secret;
		}
		return headers;
	}

	/**
	 * A route with no typed method, for a command plugin's own routes. `route` starts with "/" and is the path
	 * after the API prefix, query string included, as the typed methods pass it. Same base, auth, retry and
	 * redaction as every typed call.
	 */
	request<T>(method: string, route: string, body?: unknown, redact?: readonly string[]): Promise<T> {
		return this.call<T>(method, route, body, redact);
	}

	/** `download` for a route with no typed method: writes the file to `dest` and returns its byte count. */
	downloadTo(route: string, dest: string): Promise<number> {
		return this.download(route, dest);
	}

	/**
	 * OB-1808: stream one file to `dest`, written 0600 and renamed into place only when whole. The deadline covers
	 * the wait for the answer, not the transfer: a large dump takes as long as it takes.
	 */
	private async download(route: string, dest: string): Promise<number> {
		const scrub = (text: string): string => redactSecrets(text, [this.token]);
		const base = this.base;
		const url = `${base}${OB_API_PREFIX}${route}`;
		let abort = new AbortController();
		let res: Response;
		try {
			// OB-2160: a refused connection only. A reset mid-download is not retried here.
			res = await this.retrying(() => {
				abort = new AbortController();
				const signal = abort.signal;
				return withDeadline(`GET ${route}`, this.timeoutMs, () =>
					this.downloader({
						method: "GET",
						url,
						headers: this.authHeaders(),
						signal,
					}),
				);
			}, false, base);
		} catch (err) {
			abort.abort();
			throw new ApiError(`could not fetch from the ob API at ${base}: ${scrub((err as Error).message)}`, 0);
		}
		if (res.status < 200 || res.status >= 300) {
			throw new ApiError(scrub(this.explain({ status: res.status, body: await res.text() }, base)), res.status);
		}
		// Every file this returns is binary. A web page with a 200 is a sign-in page from something in front of the
		// API, and saving it as a dump would report success for a file that is not one.
		if ((res.headers.get("content-type") ?? "").includes("text/html")) {
			await res.body?.cancel();
			throw new ApiError(`the ob API at ${base} answered ${route} with a web page, not a file: is Cloudflare Access asking to sign in?`, res.status);
		}
		const part = `${dest}.part`;
		try {
			// The mode is set before any byte lands, so a dump is never readable by others part way through.
			rmSync(part, { force: true });
			closeSync(openSync(part, "wx", 0o600));
			const bytes = await Bun.write(part, res);
			renameSync(part, dest);
			return bytes;
		} catch (err) {
			rmSync(part, { force: true });
			const why = scrub((err as Error).message);
			// A failed write on this disk names its system call; a body that broke off does not.
			const cutOff = (err as NodeJS.ErrnoException).syscall === undefined ? why : null;
			throw new ApiError(`the download from the ob API at ${base} did not finish: ${why}`, 0, { cutOff });
		}
	}

	private serverMessage(res: ApiRawResponse): string | null {
		try {
			const message = (JSON.parse(res.body) as ObApiErrorBody)?.error?.message;
			return typeof message === "string" && message.trim() ? message : null;
		} catch {
			return null;
		}
	}

	private explain(res: ApiRawResponse, base: string): string {
		try {
			const parsed = JSON.parse(res.body) as ObApiErrorBody;
			if (parsed?.error?.message) {
				const lines = [parsed.error.message];
				// `unknown_endpoint` carries the served surface: a client that has drifted past the server it
				// is talking to finds out WHAT it may ask for, rather than only that it asked wrongly.
				if (parsed.error.code === "unknown_endpoint") {
					const served = parsed.error.served ?? describeRoutes();
					lines.push(`  this API serves:`, ...served.map((s) => `    ${s}`));
				}
				if (parsed.error.code === "api_disabled") {
					lines.push(`  that is the SERVER's token file, not this machine's: nothing here will fix it.`);
				}
				return lines.join("\n");
			}
		} catch {
			// not the envelope; fall through to the raw shape below
		}
		const snippet = res.body.trim().slice(0, 300);
		return `the ob API at ${base} answered HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`;
	}

	next(project?: string): Promise<NextResponse> {
		return this.call("GET", `${path.next}${queryString({ project })}`);
	}

	/** OB-2083: place an item in its project's queue. */
	order(id: string, body: OrderRequest): Promise<OrderResponse> {
		return this.call("POST", path.order(id), body);
	}

	items(query: ItemsQuery): Promise<ItemsResponse> {
		return this.call("GET", `${path.items}${queryString(query as Record<string, QueryValue>)}`);
	}

	createItem(body: CreateItemRequest): Promise<CreateItemResponse> {
		return this.call("POST", path.items, body);
	}

	/**
	 * `byId` (OB-2704): `id` is an internal item id ob already resolved (a spinoff row's `item_id`), not typed
	 * input, so the host skips the bare-number collision refusal (OB-1754) that exists for what a user types.
	 */
	item(id: string, opts: { byId?: boolean } = {}): Promise<ItemResponse> {
		return this.call("GET", `${path.item(id)}${queryString({ by: opts.byId ? "id" : undefined })}`);
	}

	close(id: string, body: TrackerMoveRequest): Promise<TrackerMoveResponse> {
		return this.call("POST", path.close(id), body);
	}

	reopen(id: string, body: TrackerMoveRequest): Promise<TrackerMoveResponse> {
		return this.call("POST", path.reopen(id), body);
	}

	state(id: string, body: StateRequest): Promise<StateResponse> {
		return this.call("POST", path.state(id), body);
	}

	/** `byId` (OS-334): `id` is an internal item id ob already resolved, as for `item`; typed input never sets it. */
	note(id: string, body: NoteRequest, opts: { byId?: boolean } = {}): Promise<NoteResponse> {
		return this.call("POST", `${path.notes(id)}${queryString({ by: opts.byId ? "id" : undefined })}`, body);
	}

	tags(id: string, body: TagsRequest): Promise<TagsResponse> {
		return this.call("POST", path.tags(id), body);
	}

	showRelease(id: string): Promise<ReleaseShowResponse> {
		return this.call("GET", path.releases + "/" + id.split("/").map(encodeURIComponent).join("/"));
	}

	listSnapshots(id: string): Promise<PackageSnapshotsResponse> {
		return this.call("GET", packagePath(id, false));
	}

	showSnapshot(id: string): Promise<PackageSnapshotResponse> {
		return this.call("GET", packagePath(id, true));
	}

	compareSnapshot(id: string, keys: string[]): Promise<PackageComparisonResponse> {
		const query = new URLSearchParams();
		for (const key of keys) query.append("key", key);
		return this.call("GET", packagePath(id, true) + "/compare" + (keys.length ? "?" + query : ""));
	}

	requestRelease(by: string, file: unknown): Promise<RequestReleaseResponse> {
		return this.call("POST", `${path.releases}/request`, { by, file });
	}

	releases({ stage, state, limit }: RegisterFilter): Promise<ReleaseRegisterResponse> {
		return this.call("GET", `${path.releases}${queryString({ stage, status: state, limit })}`);
	}

	tagCounts(project?: string): Promise<TagCountsResponse> {
		return this.call("GET", `${path.tagCounts}${queryString({ project })}`);
	}

	search(q: string): Promise<SearchResponse> {
		return this.call("GET", `${path.search}${queryString({ q })}`);
	}

	status(): Promise<StatusResponse> {
		return this.call("GET", path.status);
	}

	agents(all: boolean): Promise<AgentsResponse> {
		return this.call("GET", `${path.agents}${queryString({ all: all || undefined })}`);
	}

	agent(body: AgentRequest): Promise<AgentResponse> {
		return this.call("POST", path.agents, body);
	}

	agentsReset(body: AgentsResetRequest = {}): Promise<AgentsResetResponse> {
		return this.call("POST", path.agentsReset, body);
	}

	agentActive(query: AgentActiveQuery): Promise<AgentActiveResponse> {
		return this.call("GET", `${path.agentActive}${queryString({ within_min: query.within_min })}`);
	}

	leases(): Promise<LeasesResponse> {
		return this.call("GET", path.leases);
	}

	/** OB-1922: delete leases expired for over a day. */
	sweepLeases(): Promise<SweepLeasesResponse> {
		return this.call("POST", path.leasesSweep, {});
	}

	acquireLease(body: AcquireLeaseRequest): Promise<AcquireLeaseResponse> {
		return this.call("POST", path.leases, body);
	}

	releaseLease(resource: string, query: { holder: string; force?: boolean }): Promise<ReleaseLeaseResponse> {
		return this.call(
			"DELETE",
			`${path.lease(resource)}${queryString({ holder: query.holder, force: query.force || undefined })}`,
		);
	}

	/** NAMES and ages. The response type has no field a value could arrive in (357). */
	secrets(): Promise<SecretsResponse> {
		return this.call("GET", path.secrets);
	}

	readSecret(body: ReadSecretRequest): Promise<ReadSecretResponse> {
		return this.call("POST", path.secretRead, body);
	}

	/**
	 * The one call that puts a plaintext VALUE on the wire. It is declared to `call` as a value to redact,
	 * so a transport failure or a non-2xx body that carried the request back cannot print it to stderr.
	 */
	setSecret(body: SetSecretRequest): Promise<SetSecretResponse> {
		return this.call("POST", path.secrets, body, [body.value]);
	}

	removeSecret(body: RemoveSecretRequest): Promise<RemoveSecretResponse> {
		return this.call("POST", path.secretRemove, body);
	}

	// A shared project's secrets. The project is the only path parameter; the NAME goes in the body.

	/** NAMES, versions and who wrote them. The response type has no field a value could arrive in. */
	projectSecrets(project: string): Promise<ProjectSecretsResponse> {
		return this.call("GET", `${path.projects}/${encodeURIComponent(project)}/secrets`);
	}

	readProjectSecret(project: string, body: { name: string; version?: number }): Promise<ProjectSecretReadResponse> {
		return this.call("POST", `${path.projects}/${encodeURIComponent(project)}/secrets/read`, body);
	}

	/** Puts a plaintext on the wire, so the value is declared to `call` for redaction, as `setSecret` does. */
	setProjectSecret(project: string, body: { name: string; value: string }): Promise<ProjectSecretWriteResponse> {
		return this.call("POST", `${path.projects}/${encodeURIComponent(project)}/secrets/set`, body, [body.value]);
	}

	rotateProjectSecret(project: string, body: { name: string; value: string }): Promise<ProjectSecretWriteResponse> {
		return this.call("POST", `${path.projects}/${encodeURIComponent(project)}/secrets/rotate`, body, [body.value]);
	}

	removeProjectSecret(project: string, body: { name: string }): Promise<ProjectSecretRemoveResponse> {
		return this.call("POST", `${path.projects}/${encodeURIComponent(project)}/secrets/remove`, body);
	}

	/** 1305: mint a hosted OAuth state on the server and get Google's consent URL for it. */
	googleAuthUrl(body: GoogleAuthUrlRequest = {}): Promise<GoogleAuthUrlResponse> {
		return this.call("POST", path.googleAuthUrl, body);
	}

	creds(): Promise<CredsResponse> {
		return this.call("GET", path.creds);
	}

	credsCheck(body: CredsCheckRequest): Promise<CredsCheckResponse> {
		return this.call("POST", path.credsCheck, body);
	}

	// --- the config table ---------------------------------------------------------------------------

	config(key?: string): Promise<ConfigResponse> {
		return this.call("GET", key ? `${path.config}?key=${encodeURIComponent(key)}` : path.config);
	}

  configSet(body: ConfigSetRequest): Promise<ConfigSetResponse> {
    return this.call("POST", path.config, body);
  }

  // --- the ob<->issue pairs (169) ---------------------------------------------------------------------

  issueLinks(): Promise<IssuesResponse> {
    return this.call("GET", path.issues);
  }

  issueLink(body: IssueLinkRequest): Promise<IssueLinkResponse> {
    return this.call("POST", path.issueLink, body);
  }

  issueUnlink(body: IssueUnlinkRequest): Promise<IssueUnlinkResponse> {
    return this.call("POST", path.issueUnlink, body);
  }

  issuePairing(): Promise<IssuePairingResponse> {
    return this.call("GET", path.issuePairing);
  }

  githubIssues(): Promise<GithubIssuesResponse> {
    return this.call("GET", path.issueGithub);
  }

  issueReconcile(limit?: number): Promise<IssueReconcileResponse> {
    return this.call("GET", `${path.issueReconcile}${queryString({ limit })}`);
  }

  itemLink(id: string, body: ItemLinkRequest): Promise<ItemLinkResponse> {
    return this.call("POST", path.links(id), body);
  }

  editItem(id: string, body: EditItemRequest): Promise<EditItemResponse> {
    return this.call("POST", path.edit(id), body);
  }

  deleteItem(id: string): Promise<DeleteItemResponse> {
    return this.call("DELETE", path.item(id));
  }

  today(body: TodayRequest): Promise<TodayResponse> {
    return this.call("POST", path.today, body);
  }

  focus(): Promise<FocusResponse> {
    return this.call("GET", path.focus);
  }

  focusSet(body: FocusRequest): Promise<FocusResponse> {
    return this.call("POST", path.focus, body);
  }

  // --- the triage inbox (375) ------------------------------------------------------------------------

  triage(): Promise<TriageResponse> {
    return this.call("GET", path.triage);
  }

  triageClear(id: string): Promise<TriageActionResponse> {
    return this.call("POST", path.triageClear(id));
  }

  triageReject(id: string, body?: TriageRejectRequest): Promise<TrackerMoveResponse> {
    return this.call("POST", path.triageReject(id), body);
  }

  // --- ingested WhatsApp (366) -----------------------------------------------------------------------
  //
  // Ingested messages, then the rest of `ob whatsapp` (OB-1809). `sync` is a host job; `bridge` is never served.

  whatsappSearch(q: string, limit?: number): Promise<WhatsappSearchResponse> {
    return this.call("GET", `${path.whatsappSearch}${queryString({ q, limit })}`);
  }

  whatsappThread(query: WhatsappThreadQuery): Promise<WhatsappThreadResponse> {
    return this.call("GET", `${path.whatsappThread}${queryString({ chat_jid: query.chat_jid, limit: query.limit, before: query.before })}`);
  }

  whatsappRecent(query: { limit?: number | undefined; since?: string | undefined } = {}): Promise<WhatsappRecentResponse> {
    return this.call("GET", `${path.whatsappRecent}${queryString({ limit: query.limit, since: query.since })}`);
  }

  /** Never retried: a send that timed out may still have gone. The caller has already asked the human. */
  whatsappSend(body: WhatsappSendRequest): Promise<WhatsappSendResponse> {
    return this.call("POST", path.whatsappSend, body);
  }

  whatsappPref(body: WhatsappPrefRequest): Promise<WhatsappPrefResponse> {
    return this.call("POST", path.whatsappPrefs, body);
  }

  whatsappPrefChats(list: "hidden" | "favorites"): Promise<WhatsappPrefChatsResponse> {
    return this.call("GET", `${path.whatsappPrefs}/${list}`);
  }

  // --- ingested Gmail + Calendar (415) ----------------------------------------------------------------
  //
  // Store reads plus sync ON THE HOST. `ob google auth` never reaches these (420: persist is POST /secrets);
  // `ob google auth-url` (1305) is its own endpoint, above.

  gmailSearch(q: string, limit?: number, account?: string): Promise<GmailSearchResponse> {
    return this.call("GET", `${path.gmailSearch}${queryString({ q, limit, account })}`);
  }

  gmailList(
    query: { limit?: number | undefined; since?: string | undefined; account?: string | undefined } = {},
  ): Promise<GmailListResponse> {
    return this.call(
      "GET",
      `${path.gmailList}${queryString({ limit: query.limit, since: query.since, account: query.account })}`,
    );
  }

  gmailSync(body: GmailSyncRequest = {}): Promise<GmailSyncResponse> {
    return this.call("POST", path.gmailSync, body);
  }

  /** 1680: read one message (headers, text, attachment list) on the host. Read-only. */
  gmailMessage(id: string, account?: string): Promise<GmailMessageResponse> {
    return this.call("GET", `${path.gmailMessage(id)}${queryString({ account })}`);
  }

  /** 1680: a message's attachments with their bytes (`name` picks one); the caller writes the files. */
  gmailAttachments(id: string, name?: string, account?: string): Promise<GmailAttachmentsResponse> {
    return this.call("GET", `${path.gmailAttachments(id)}${queryString({ name, account })}`);
  }

  /** 1757: create a Gmail DRAFT on the host. Never sends. */
  gmailDraftCreate(body: GmailDraftCreateRequest, account: string): Promise<GmailDraftResponse> {
    return this.call("POST", `${path.gmailDrafts}${queryString({ account })}`, body);
  }

  gmailDraftShow(id: string, account: string): Promise<GmailDraftResponse> {
    return this.call("GET", `${path.gmailDraft(id)}${queryString({ account })}`);
  }

  /** OB-1750: the newest drafts. Reads only. */
  gmailDraftList(account: string, limit?: number): Promise<GmailDraftListResponse> {
    return this.call("GET", `${path.gmailDrafts}${queryString({ limit, account })}`);
  }

  /** OB-1750: edit a draft in place. Never sends. */
  gmailDraftEdit(id: string, body: GmailDraftEditRequest, account: string): Promise<GmailDraftResponse> {
    return this.call("POST", `${path.gmailEditDraft(id)}${queryString({ account })}`, body);
  }

  /** OB-1750: delete a draft outright. The `confirm: true` literal is the type: there is no unconfirmed call. */
  gmailDraftDelete(id: string, opts: { confirm: true; account: string }): Promise<GmailDraftDeleteResponse> {
    return this.call(
      "DELETE",
      `${path.gmailDraft(id)}${queryString({ confirm: opts.confirm ? "true" : undefined, account: opts.account })}`,
    );
  }

  /** 1757: send an EXISTING draft. The `confirm: true` literal is the type: there is no unconfirmed call. */
  gmailSendDraft(id: string, body: GmailSendDraftRequest, account: string): Promise<GmailSendDraftResponse> {
    return this.call("POST", `${path.gmailSendDraft(id)}${queryString({ account })}`, body);
  }

  calAgenda(): Promise<AgendaResponse> {
    return this.call("GET", path.calAgenda);
  }

  calSync(body: CalSyncRequest = {}): Promise<CalSyncResponse> {
    return this.call("POST", path.calSync, body);
  }

	// --- the spinoff queue (360) ----------------------------------------------------------------------
	//
	// The DATA half of `ob spinoff`. Nothing below opens a tab, creates a worktree or probes a process
	// table: those happen on this machine, in the client handler, between the claim and the stamp.

	spinoffConfig(): Promise<SpinoffConfigResponse> {
		return this.call("GET", path.spinoffConfig);
	}

	/** What is live now, for `ob spinoff sweep`. */
	spinoffLive(): Promise<SpinoffLive> {
		return this.call("GET", path.spinoffLive);
	}

	spinoffs(query: SpinoffsQuery): Promise<SpinoffsResponse> {
		return this.call("GET", `${path.spinoffs}${queryString({ status: query.status })}`);
	}

	/** 1226: the rows that SERVE one item — an id in the BODY, never in the url (357). */
	spinoffServing(body: SpinoffServingRequest): Promise<SpinoffsResponse> {
		return this.call("POST", path.spinoffServing, body);
	}

	/** OB-2131: the planned files of each row's ticket's newest go check. */
	spinoffPlannedFiles(body: SpinoffPlannedFilesRequest): Promise<SpinoffPlannedFilesResponse> {
		return this.call("POST", path.spinoffPlannedFiles, body);
	}

	/** OS-47: a ticket's declared files, or one `overlap` decision recorded on its trail. */
	spinoffOverlap(body: SpinoffOverlapRequest): Promise<SpinoffOverlapResponse> {
		return this.call("POST", path.spinoffOverlap, body);
	}

	/** OB-1825: record a measure-twice verdict. The server computes it. */
	spinoffCheck(body: SpinoffCheckRequest): Promise<SpinoffCheckResponse> {
		return this.call("POST", path.spinoffCheck, body);
	}

	enqueueSpinoff(body: EnqueueSpinoffRequest): Promise<EnqueueSpinoffResponse> {
		return this.call("POST", path.spinoffs, body);
	}

	spinoffLaunchable(body: LaunchableRequest): Promise<LaunchableResponse> {
		return this.call("POST", path.spinoffLaunchable, body);
	}

	/** The exclusion (308): one conditional update on the server, so two drains cannot both win a row. */
	async claimSpinoff(body: ClaimSpinoffRequest): Promise<ClaimSpinoffResponse> {
		const res = await this.call<ClaimSpinoffResponse>("POST", path.spinoffClaim, body);
		ensureClaimScope(res);
		return res;
	}

	stampSpinoff(body: StampSpinoffRequest): Promise<StampSpinoffResponse> {
		return this.call("POST", path.spinoffStamp, body);
	}

	landSpinoff(body: LandSpinoffRequest): Promise<LandSpinoffResponse> {
		return this.call("POST", path.spinoffLand, body);
	}

	recordSpinoffTokens(body: RecordSpinoffTokensRequest): Promise<RecordSpinoffTokensResponse> {
		return this.call("POST", path.spinoffTokens, body);
	}

	readySpinoff(body: ReadySpinoffRequest): Promise<ReadySpinoffResponse> {
		return this.call("POST", path.spinoffReady, body);
	}

	sendBackSpinoff(body: SendBackSpinoffRequest): Promise<SendBackSpinoffResponse> {
		return this.call("POST", path.spinoffSendBack, body);
	}

	/** OB-2180: a landed row back to building. */
	reopenSpinoff(body: ReopenSpinoffRequest): Promise<ReopenSpinoffResponse> {
		return this.call("POST", path.spinoffReopen, body);
	}

	/** OS-235: a handed-off row back to building, for more work on the same row. */
	resumeSpinoff(body: ResumeSpinoffRequest): Promise<ResumeSpinoffResponse> {
		return this.call("POST", path.spinoffResume, body);
	}

	recordSpinoffVerdict(body: SpinoffVerdictRequest): Promise<SpinoffVerdictResponse> {
		return this.call("POST", path.spinoffVerdict, body);
	}

	/** OS-183: move a row's role phase. */
	setSpinoffPhase(body: SpinoffPhaseRequest): Promise<SpinoffPhaseResponse> {
		return this.call("POST", path.spinoffPhase, body);
	}

	/** OB-2172: record (failed) or clear (sent) a row's readying-note failure. */
	recordSpinoffNoteError(body: SpinoffNoteErrorRequest): Promise<SpinoffNoteErrorResponse> {
		return this.call("POST", path.spinoffNoteError, body);
	}

	/** OB-1991: one model-trial operation, run where the store is. */
	spinoffTrial(body: SpinoffTrialRequest): Promise<SpinoffTrialResponse> {
		return this.call("POST", path.spinoffTrial, body);
	}

	reclaimSpinoffs(): Promise<ReclaimSpinoffsResponse> {
		return this.call("POST", path.spinoffReclaim, {});
	}

	spinoffCleanupGuard(body: CleanupGuardRequest): Promise<CleanupGuardResponse> {
		return this.call("POST", path.spinoffCleanupGuard, body);
	}

	// --- 416: already-servable commands ----------------------------------------------------------------

	projects(): Promise<ProjectsResponse> {
		return this.call("GET", path.projects);
	}

	projectCreate(body: ProjectCreateRequest): Promise<ProjectCreateResponse> {
		return this.call("POST", path.projects, body);
	}

	projectEdit(name: string, body: ProjectEditRequest): Promise<ProjectEditResponse> {
		return this.call("POST", `${path.projects}/${encodeURIComponent(name)}/edit`, body);
	}

	projectRename(name: string, body: ProjectRenameRequest): Promise<ProjectRenameResponse> {
		return this.call("POST", `${path.projects}/${encodeURIComponent(name)}/rename`, body);
	}

	projectRemove(name: string, force: boolean): Promise<ProjectRemoveResponse> {
		return this.call("DELETE", `${path.projects}/${encodeURIComponent(name)}${queryString({ force: force ? "true" : undefined })}`);
	}

	// --- OB-2255: teams ---

	teams(): Promise<TeamsResponse> {
		return this.call("GET", path.teams);
	}

	team(name: string): Promise<TeamResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}`);
	}

	teamCreate(body: TeamCreateRequest): Promise<TeamResponse> {
		return this.call("POST", path.teams, body);
	}

	teamEdit(name: string, body: TeamEditRequest): Promise<TeamResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/edit`, body);
	}

	teamJoin(name: string, projects: string[]): Promise<TeamJoinResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/join`, { projects });
	}

	teamMove(name: string, project: string): Promise<TeamMoveResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/move`, { project });
	}

	teamLeave(projects: string[]): Promise<TeamLeaveResponse> {
		return this.call("POST", `${path.teams}/leave`, { projects });
	}

	teamRemove(name: string, force: boolean): Promise<TeamRemoveResponse> {
		return this.call("DELETE", `${path.teams}/${encodeURIComponent(name)}${queryString({ force: force ? "true" : undefined })}`);
	}

	// --- role runs (`ob role`) ---

	roleRuns(name: string, role?: string): Promise<RoleRunsResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}/runs${queryString({ role })}`);
	}

	roleRunMark(name: string, body: RoleRunMarkRequest): Promise<RoleRunResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/runs`, { ...body, role_client: ROLE_CLIENT_LEVEL });
	}

	roleRunUpdate(name: string, id: number, body: RoleRunUpdateRequest): Promise<RoleRunResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/runs/${id}`, { ...body, role_client: ROLE_CLIENT_LEVEL });
	}

	// --- a role's start brief and successor note (`ob role brief`, `ob role note`) ---

	async dependencyReleases(name: string): Promise<DependencyReleaseResponse> {
		const response = await this.call<DependencyReleaseResponse>("POST", `${path.teams}/${encodeURIComponent(name)}/tick/dependency-releases`, {});
		if (!Array.isArray(response?.written) || response.written.some(w => !Number.isSafeInteger(w?.id) || w.id < 1 ||
			w.kind !== "dependency-release" || typeof w.ref !== "string" || !w.ref.trim())) {
			throw new AppError("invalid dependency release response");
		}
		return response;
	}

	staleBuilder(name: string, body: StaleBuilderRequest): Promise<StaleBuilderResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/tick/stale-builder`, body);
	}

	/** `usage`: the dispatch gate's lines as read on this machine, sent as `?usage=critical|pace` (none: no line applies). */
	roleTick(name: string, usage?: DispatchUsage): Promise<RoleTickResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}/tick${queryString({ usage: usageParam(usage) })}`);
	}

	roleBrief(name: string, role: string): Promise<RoleBriefResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}/brief${queryString({ role })}`);
	}

	roleNote(name: string, body: RoleNoteRequest): Promise<RoleRunResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/notes`, body);
	}

	roleNoteShown(name: string, runId: number): Promise<{ ok: true }> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/runs/${runId}/note-shown`, {});
	}

	// --- a role's planned next steps (`ob role next`) ---

	roleActivity(name: string): Promise<RoleActivityResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}/activity?role=architect`);
	}

	roleIdle(name: string, body: RoleIdleRequest): Promise<RoleIdleResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/idle`, body);
	}

	roleSteps(name: string, role?: string): Promise<RoleStepsResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}/steps${queryString({ role })}`);
	}

	roleStepAdd(name: string, body: RoleStepAddRequest): Promise<RoleStepResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/steps`, body);
	}

	roleStepUpdate(name: string, id: number, body: RoleStepUpdateRequest): Promise<RoleStepResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/steps/${id}`, body);
	}

	// --- a team role's inbox (`ob send`, `ob inbox`) ---

	roleMessageSend(name: string, body: RoleMessageRequest): Promise<RoleMessageResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/inbox`, body);
	}

	roleMessages(name: string, role: string, unread: boolean): Promise<RoleMessagesResponse> {
		return this.call("GET", `${path.teams}/${encodeURIComponent(name)}/inbox${queryString({ role, unread: unread ? "true" : "false" })}`);
	}

	roleMessagesRead(name: string, role: string, ids: number[], by: string): Promise<RoleMessagesResponse> {
		return this.call("POST", `${path.teams}/${encodeURIComponent(name)}/inbox/read`, { role, ids, by });
	}

	brief(query: { q?: string; in_flight?: boolean } = {}): Promise<BriefResponse> {
		return this.call("GET", `${path.brief}${queryString({ q: query.q, in_flight: query.in_flight === true ? "true" : undefined })}`);
	}

	logList(query: { type?: string | undefined; since?: string | undefined } = {}): Promise<LogListResponse> {
		return this.call("GET", `${path.log}${queryString({ type: query.type, since: query.since })}`);
	}

	logCreate(body: LogCreateRequest): Promise<LogCreateResponse> {
		return this.call("POST", path.log, body);
	}

	jobs(): Promise<JobsResponse> {
		return this.call("GET", path.jobs);
	}

	hostJobStart(req: HostJobRequest): Promise<HostJobResponse> {
		return this.call("POST", path.hostJobs, req);
	}

	hostJobList(): Promise<HostJobsResponse> {
		return this.call("GET", path.hostJobs);
	}

	hostJob(id: string): Promise<HostJobResponse> {
		return this.call("GET", `${path.hostJobs}/${encodeURIComponent(id)}`);
	}

	/** The tree a succeeded host job wrote, as a tar.gz at `dest`. The server breaks the download off when its tar fails. */
	async hostJobFiles(id: string, dest: string): Promise<number> {
		try {
			return await this.download(`${path.hostJobs}/${encodeURIComponent(id)}/files`, dest);
		} catch (err) {
			if (!(err instanceof ApiError) || err.cutOff === null) throw err;
			throw new ApiError(
				`the server did not finish the archive of host job ${id}: the download was cut off partway (${err.cutOff}). Nothing was unpacked. If tar failed there, the server's log says why`,
				err.status,
			);
		}
	}

	dbSnapshotFetch(name: string, dest: string): Promise<number> {
		return this.download(`/db/snapshots/${encodeURIComponent(name)}`, dest);
	}

	deploys(): Promise<DeploysResponse> {
		return this.call("GET", path.deploys);
	}

	deployRecord(body: DeployRecordRequest): Promise<DeployRecordResponse> {
		return this.call("POST", path.deploys, body);
	}

	deploySmokeRecord(body: DeploySmokeRecordRequest): Promise<DeploySmokeRecordResponse> {
		return this.call("POST", path.deploySmoke, body);
	}

	deployRun(body: DeployRunRequest): Promise<DeployRunResponse> {
		return this.call("POST", path.deployRun, body);
	}

	alerts(): Promise<AlertsResponse> {
		return this.call("GET", path.alerts);
	}

	alertsSnooze(key: string): Promise<AlertSnoozeResponse> {
		return this.call("POST", path.alertsSnooze, { key });
	}

	plans(): ReturnType<typeof import("../commands/plan.ts").localPlans> {
		const path = (id: string) => "/plans/" + encodeURIComponent(id);
		return {
			add: body => this.call("POST", "/plans", body),
			list: query => this.call("GET", "/plans" + queryString(query as Record<string, QueryValue>)),
			show: id => this.call("GET", path(id)),
			set: (id, body) => this.call("POST", path(id) + "/set", body),
			resolve: (id, input) => this.call("POST", path(id) + "/resolve", input),
			reopen: (id, input) => this.call("POST", path(id) + "/reopen", input),
		};
	}

	staff(): ReturnType<typeof staffAdmin> {
		return {
			list: () => this.call("GET", "/staff"),
			resolve: ({ email, releaseId, decision, madeBy }) =>
				this.call("GET", "/staff/resolve" + queryString({ email, release: releaseId, decision, made_by: madeBy })),
			bootstrapCeo: (body) => this.call("POST", "/staff/bootstrap-ceo", body),
			setRole: (body) => this.call("POST", "/staff/roles", body),
			endRole: (body) => this.call("POST", "/staff/roles/end", body),
			assign: (key, body) => this.call("POST", `/staff/projects/${encodeURIComponent(key)}/roles`, body),
			unassign: (key, body) => this.call("POST", `/staff/projects/${encodeURIComponent(key)}/roles/end`, body),
			grant: (body) => this.call("POST", "/staff/grants", body),
			revoke: (id, body) => this.call("POST", `/staff/grants/${grantId(id)}/revoke`, body),
		};
	}

	capabilities(): ReturnType<typeof listCapabilities> {
		return this.call("GET", "/capabilities");
	}

	capability(key: string): ReturnType<typeof showCapability> {
		return this.call("GET", `/capabilities/${encodeURIComponent(key)}`);
	}

	writeCapability(action: keyof typeof capabilityWrites, key: string, input: CapabilityInput): Promise<unknown> {
		if (action === "add") return this.call("POST", "/capabilities", { key, ...input });
		return this.call("POST", `/capabilities/${encodeURIComponent(key)}/${action}`, input);
	}

	docs(project?: string): Promise<DocsResponse> {
		return this.call("GET", `${path.docs}${queryString({ project })}`);
	}

	doc(id: string): Promise<DocResponse> {
		return this.call("GET", path.doc(id));
	}

	docCreate(body: DocCreateRequest): Promise<DocResponse> {
		return this.call("POST", path.docs, body);
	}

	docSet(id: string, body: DocSetRequest): Promise<DocResponse> {
		return this.call("POST", path.docSet(id), body);
	}

	decisions(status?: string): Promise<DecisionsResponse> {
		return this.call("GET", `${path.decisions}${queryString({ status })}`);
	}

	decision(id: string): Promise<DecisionShowResponse> {
		return this.call("GET", path.decision(id));
	}

	decisionSupersede(body: DecisionSupersedeRequest): Promise<DecisionSupersedeResponse> {
		return this.call("POST", path.decisionSupersede, body);
	}

	learnings(status?: string): Promise<LearningsResponse> {
		return this.call("GET", `${path.learnings}${queryString({ status })}`);
	}

	learning(id: string): Promise<LearningShowResponse> {
		return this.call("GET", path.learning(id));
	}

	roadmaps(): Promise<RoadmapsResponse> {
		return this.call("GET", path.roadmaps);
	}

	roadmap(id: string): Promise<RoadmapShowResponse> {
		return this.call("GET", path.roadmap(id));
	}

	roadmapAddMember(roadmapId: string, body: RoadmapAddMemberRequest): Promise<RoadmapAddMemberResponse> {
		return this.call("POST", path.roadmapMembers(roadmapId), body);
	}

	standupLatest(): Promise<StandupLatestResponse> {
		return this.call("GET", path.standupLatest);
	}

	standupSave(body: StandupWriteRequest): Promise<StandupWriteResponse> {
		return this.call("POST", path.standupSave, body);
	}

	standupSet(body: StandupWriteRequest): Promise<StandupWriteResponse> {
		return this.call("POST", path.standupSet, body);
	}

	standupPosted(date?: string): Promise<StandupPostedResponse> {
		return this.call("POST", path.standupPosted, date ? { date } : {});
	}

	slackUnread(limit?: number): Promise<SlackUnreadResponse> {
		return this.call("GET", `${path.slackUnread}${queryString({ limit })}`);
	}

	people(): Promise<PeopleResponse> {
		return this.call("GET", path.people);
	}
	peopleCreate(body: PersonCreateRequest): Promise<PersonCreateResponse> {
		return this.call("POST", path.people, body);
	}
	peopleShow(q: string, reveal?: boolean): Promise<PersonShowResponse> {
		return this.call("GET", `${path.peopleShow}${queryString({ q, reveal: reveal === true ? "true" : undefined })}`);
	}
	peopleSet(body: PersonSetRequest): Promise<PersonSetResponse> {
		return this.call("POST", path.peopleSet, body);
	}
	peopleRm(body: PersonRmRequest): Promise<PersonRmResponse> {
		return this.call("POST", path.peopleRm, body);
	}
	whois(handle: string): Promise<WhoisResponse> {
		return this.call("GET", `${path.whois}${queryString({ handle })}`);
	}
	// --- OB-2276: CI on main and the GitHub hooks ---
	ciMain(query: { project?: string | undefined } = {}): Promise<CiMainResponse> {
		return this.call("GET", `${path.ciMain}${queryString({ project: query.project })}`);
	}
	ciMainNotify(body: { project?: string | null }): Promise<CiMainNotifyResponse> {
		return this.call("POST", path.ciMainNotify, body);
	}
	githubHooks(apply: boolean): Promise<GithubHooksResponse> {
		return apply ? this.call("POST", path.githubHooks, {}) : this.call("GET", path.githubHooks);
	}
	// --- OB-2271: persona tournaments ---
	tournamentList(query: { repo?: string | undefined } = {}): Promise<TournamentListResponse> {
		return this.call("GET", `${path.tournaments}${queryString({ repo: query.repo })}`);
	}
	tournamentAdd(body: TournamentAddRequest): Promise<TournamentResponse> {
		return this.call("POST", path.tournaments, body);
	}
	tournamentShow(id: number): Promise<TournamentViewResponse> {
		return this.call("GET", `${path.tournaments}/${id}`);
	}
	tournamentCandidate(id: number, body: TournamentCandidateRequest): Promise<TournamentCandidateResponse> {
		return this.call("POST", `${path.tournaments}/${id}/candidates`, body);
	}
	tournamentRecord(id: number, body: TournamentRecordRequest): Promise<TournamentMatchResponse> {
		return this.call("POST", `${path.tournaments}/${id}/matches`, body);
	}
	tournamentPick(id: number, body: TournamentPickRequest): Promise<TournamentResponse> {
		return this.call("POST", `${path.tournaments}/${id}/pick`, body);
	}
	overnightStart(body: OvernightStartRequest): Promise<OvernightStartResponse> {
		return this.call("POST", path.overnightStart, body);
	}
	overnightDecide(body: OvernightDecideRequest): Promise<OvernightDecisionResponse> {
		return this.call("POST", path.overnightDecide, body);
	}
	overnightSummary(body: OvernightSummaryRequest): Promise<OvernightRunResponse> {
		return this.call("POST", path.overnightSummary, body);
	}
	overnightShow(body: OvernightShowRequest): Promise<OvernightNightResponse> {
		return this.call("POST", path.overnightShow, body);
	}
	overnightRuns(query: { project?: string | undefined; since?: string | undefined } = {}): Promise<OvernightRunsResponse> {
		return this.call("GET", `${path.overnightRuns}${queryString({ project: query.project, since: query.since })}`);
	}
	overnightBackfill(body: OvernightBackfillRequest): Promise<OvernightBackfillResponse> {
		return this.call("POST", path.overnightBackfill, body);
	}
	reviewMissAdd(body: ReviewMissAddRequest): Promise<ReviewMissAddResponse> {
		return this.call("POST", path.reviewMisses, body);
	}
	// --- scheduled jobs (`ob schedule`, OS-310) ---

	schedules(all: boolean): Promise<SchedulesResponse> {
		return this.call("GET", `${path.schedules}${queryString({ all: all ? "true" : undefined })}`);
	}

	scheduleCreate(body: ScheduleCreateRequest): Promise<ScheduleResponse> {
		return this.call("POST", path.schedules, body);
	}

	scheduleShow(ref: string, runs: number): Promise<ScheduleShowResponse> {
		return this.call("GET", `${path.schedules}/${encodeURIComponent(ref)}${queryString({ runs: String(runs) })}`);
	}

	scheduleUpdate(ref: string, body: ScheduleUpdateRequest): Promise<ScheduleResponse> {
		return this.call("POST", `${path.schedules}/${encodeURIComponent(ref)}`, body);
	}

	scheduleRun(ref: string): Promise<ScheduleResponse> {
		return this.call("POST", `${path.schedules}/${encodeURIComponent(ref)}/run`, {});
	}

	scheduleDelete(ref: string): Promise<ScheduleResponse> {
		return this.call("DELETE", `${path.schedules}/${encodeURIComponent(ref)}`);
	}

	/** OS-311: claim this machine's due jobs (`ob role tick`). */
	scheduleTick(body: ScheduleTickRequest): Promise<ScheduleTickResponse> {
		return this.call("POST", `${path.schedules}/tick`, body);
	}

	/** OS-311: record how a claimed command run ended. */
	scheduleRunFinish(runId: number, body: ScheduleRunFinishRequest): Promise<ScheduleRunFinishResponse> {
		return this.call("POST", `${path.schedules}/runs/${runId}/finish`, body);
	}

	/** The good-night lock (`ob night status`, the guards, `ob role tick`). */
	night(): Promise<NightResponse> {
		return this.call("GET", path.night);
	}

	/** The machine holds for flake work (`ob flake holds`, the launch prompt). */
	flakeHolds(): Promise<FlakeHoldsResponse> {
		return this.call("GET", path.flakeHolds);
	}

	flakeHold(body: FlakeHoldRequest): Promise<FlakeHoldResponse> {
		return this.call("POST", path.flakeHold, body);
	}

	flakeLift(body: FlakeLiftRequest): Promise<FlakeLiftResponse> {
		return this.call("POST", path.flakeLift, body);
	}

	nightStart(body: NightStartRequest): Promise<NightStartResponse> {
		return this.call("POST", `${path.night}/start`, body);
	}

	nightEnd(body: NightEndRequest): Promise<NightEndResponse> {
		return this.call("POST", `${path.night}/end`, body);
	}

	/** OS-170: `ob machine audit`. */
	machineAudit(query: { since?: string | undefined; stale_days?: number | undefined } = {}): Promise<MachineAuditResponse> {
		return this.call("GET", `${path.machineAudit}${queryString(query)}`);
	}
	reviewMissTop(query: { scope?: string | undefined; limit?: number | undefined } = {}): Promise<ReviewMissTopResponse> {
		return this.call("GET", `${path.reviewMissesTop}${queryString(query)}`);
	}
	cursorGet(skill: string, key: string): Promise<CursorGetResponse> {
		return this.call("GET", `${path.cursors}${queryString({ skill, key })}`);
	}
	cursorSet(body: CursorSetRequest): Promise<CursorSetResponse> {
		return this.call("POST", path.cursors, body);
	}
	testUsers(query: { role?: string | undefined; env?: string | undefined } = {}): Promise<TestUsersResponse> {
		return this.call("GET", `${path.testUsers}${queryString(query)}`);
	}
	testUserCreate(body: TestUserCreateRequest): Promise<TestUserCreateResponse> {
		return this.call("POST", path.testUsers, body, [body.value]);
	}
	testUserShow(label: string): Promise<TestUserShowResponse> {
		return this.call("GET", `${path.testUsersShow}${queryString({ label })}`);
	}
	testUserCheck(body: TestUserCheckRequest): Promise<TestUserCheckResponse> {
		return this.call("POST", path.testUsersCheck, body);
	}
	sync(body: SyncRequest = {}): Promise<SyncResponse> {
		return this.call("POST", path.sync, body);
	}
}
