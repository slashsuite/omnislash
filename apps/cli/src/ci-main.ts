// OB-2276: GitHub webhooks into ob, and a red run on `main` tells the team's sentinel.
//
// GitHub pushes each event to `POST /api/ob/github/webhook` within seconds of it happening, so no agent has to
// poll GitHub to learn that `main` went red. The receiver (api/server.ts) checks GitHub's HMAC signature, records
// the delivery once by its `X-GitHub-Delivery` id, keeps a short summary in the `event` store, and hands a
// completed `workflow_run` to `handleRun` here. This file holds every rule; the server and the CLI only call it.
//
// The rules for a completed run of main's own gate (a push, schedule or workflow_dispatch run on `main`):
//   * failure, timed_out or startup_failure (never cancelled): told ONCE per run id to the project's team's
//     sentinel (`teamHandoffTarget`; OS-181: never the architect). The note is stored in the sentinel's inbox
//     (`sendRoleMessage`, as `ob send <team> sentinel --from ci-main --no-deliver` would), with no T3: the role tick
//     delivers it to the sentinel. A project in no team is told nobody, but its row is still written, so
//     `ob alerts` shows it until main is green again.
//   * a red run whose failed job or step is the dependency audit files one high ticket per repo and workflow
//     while it is open (`auditTicket`), whether or not a team is told, and the note names it.
//   * success: when that workflow has a told failure not yet recovered, one "green again" line, once, and a
//     note (never a close) on the audit ticket the red runs named.
// A row in `ci_main_notice` is the record that a run was told. It is claimed BEFORE the send (insert, conflict
// does nothing) and removed again if the send fails, so two deliveries never both send and a failed send leaves
// no row: the hourly catch-up (`ob ci main --notify`, the `ci-main` job) then finds the run unrecorded and tries
// again.
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { nowIso } from "./db.ts";
import { AppError } from "./errors.ts";
import { getSecret, hasSecret, type MasterKey } from "./secrets.ts";
import { recordEventFor } from "./events.ts";
import { settingFor } from "./settings.ts";
import { listProjects, parseRemote, type Project } from "./project.ts";
import { defineSeam } from "./test-seams.ts";
import { storeTeamOf, teamHandoffTarget } from "./team.ts";
import { sendRoleMessage } from "./inbox.ts";
import { appendNote, createItem, getItem } from "./items.ts";
import { displayRef } from "./refs.ts";
import { PRIORITY_HIGH } from "./priority.ts";

/** The receiver's path under the API prefix. Matched exactly (method POST) and served without a bearer token. */
export const GITHUB_WEBHOOK_PATH = "/api/ob/github/webhook";
/**
 * Where GitHub sends events: the public URL of the receiver, from the `github_webhook_url` setting (the API's
 * public origin plus GITHUB_WEBHOOK_PATH). Empty by default: `ob ci hooks` refuses until it is set.
 */
async function githubWebhookUrl(store: Store): Promise<string> {
  const url = await settingFor(store, "github_webhook_url");
  if (!url) throw new AppError(`github_webhook_url is not set (ob config set github_webhook_url https://<api host>${GITHUB_WEBHOOK_PATH})`);
  return url;
}
/** The encrypted-store secret both GitHub and the receiver sign with. Never printed. */
export const WEBHOOK_SECRET_NAME = "github-webhook-secret";
/** The events every hook sends: the CI run, and the PR and push events OB-2277 moves onto (so it needs no second hook). */
export const HOOK_EVENTS: readonly string[] = ["workflow_run", "check_suite", "pull_request", "push"];
/** The conclusions that are a red `main`. `cancelled` is not: it is a person or a newer push stopping the run. */
const RED_CONCLUSIONS: ReadonlySet<string> = new Set(["failure", "timed_out", "startup_failure"]);
/** The branch watched. */
const MAIN_BRANCH = "main";
/** The events that run main's own gate: a push, the daily schedule and a manual dispatch. A pull_request run is not main's gate. */
const MAIN_GATE_EVENTS: ReadonlySet<string> = new Set(["push", "schedule", "workflow_dispatch"]);
/** A job or step whose name says it runs the dependency audit. */
const AUDIT_NAME = /audit/i;

/** The webhook secret from the encrypted store, or null when none is stored. */
export async function readWebhookSecret(store: Store, key: MasterKey): Promise<string | null> {
  if (!(await hasSecret(store, WEBHOOK_SECRET_NAME))) return null;
  return getSecret(store, WEBHOOK_SECRET_NAME, key.get());
}

/** The webhook secret, or a refusal naming the command that sets it: `github hooks --yes` signs every hook with it. */
export async function requireWebhookSecret(store: Store, key: MasterKey): Promise<string> {
  const secret = await readWebhookSecret(store, key);
  if (secret === null) throw new AppError(`the webhook secret is not set: ob secret set ${WEBHOOK_SECRET_NAME} (a generated value), then run this again`);
  return secret;
}

// --- GitHub REST --------------------------------------------------------------------------------------------

/** The slice of GitHub's REST API this file uses. A fake in tests; `httpGithubRest` with the `github` secret on the host. */
export interface GithubRest {
  request<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T>;
}

/** The real REST client. The token goes in the Authorization header only, never in a message or a URL. */
export function httpGithubRest(token: string, fetchImpl: typeof fetch = fetch): GithubRest {
  return {
    async request<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
      const res = await fetchImpl(`https://api.github.com${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "omnislash-ob",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) {
        let detail = "";
        try {
          detail = ((await res.json()) as { message?: string }).message ?? "";
        } catch {
          /* no body */
        }
        throw new Error(`GitHub ${method} ${path} -> ${res.status}${detail ? ` (${detail})` : ""}`);
      }
      return (res.status === 204 ? null : await res.json()) as T;
    },
  };
}

/** Test seam: the REST client every path here uses instead of the real one. */
const restSeam = defineSeam<GithubRest | null>("ci-main.githubRest", null);
export function __setGithubRest(next: GithubRest | null): () => void {
  return restSeam.set(next);
}
/** The REST client: the test seam when one is set, else `make()` (which reads the token). */
export async function githubRestFor(make: () => Promise<GithubRest>): Promise<GithubRest> {
  return restSeam.get() ?? (await make());
}

// --- the signature ------------------------------------------------------------------------------------------

/**
 * Does `header` (GitHub's `X-Hub-Signature-256`, `sha256=<hex>`) sign `body` with `secret`? Constant-time on
 * the digest; a missing, malformed or wrong header is false. Pure.
 */
export function verifyWebhookSignature(secret: string, body: string, header: string | null): boolean {
  if (!header || !header.startsWith("sha256=")) return false;
  const given = header.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const want = createHmac("sha256", secret).update(body, "utf8").digest();
  return timingSafeEqual(want, Buffer.from(given, "hex"));
}

/** The signature GitHub would send for `body`. For tests and for nothing else. Pure. */
export function signWebhookBody(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

// --- a run --------------------------------------------------------------------------------------------------

/** A completed workflow run, from a webhook payload or the REST run list (the two share the run's shape). */
export interface CiRun {
  runId: string;
  /** `owner/name`. */
  repo: string;
  workflowId: string;
  workflow: string;
  branch: string;
  event: string;
  conclusion: string | null;
  sha: string;
  /** The head commit's first line. */
  subject: string;
  url: string;
}

interface RawRun {
  id?: number | string;
  name?: string;
  workflow_id?: number | string;
  head_branch?: string | null;
  event?: string;
  status?: string;
  conclusion?: string | null;
  head_sha?: string;
  head_commit?: { message?: string } | null;
  display_title?: string;
  html_url?: string;
  created_at?: string;
  repository?: { full_name?: string };
}

/** A REST or webhook run as a `CiRun`; `repo` is the fallback when the run carries no repository. Pure. */
function ciRunFrom(raw: RawRun, repo?: string): CiRun {
  const message = raw.head_commit?.message ?? raw.display_title ?? "";
  return {
    runId: String(raw.id ?? ""),
    repo: raw.repository?.full_name ?? repo ?? "",
    workflowId: String(raw.workflow_id ?? ""),
    workflow: raw.name ?? "",
    branch: raw.head_branch ?? "",
    event: raw.event ?? "",
    conclusion: raw.conclusion ?? null,
    sha: raw.head_sha ?? "",
    subject: message.split("\n")[0]!.trim(),
    url: raw.html_url ?? "",
  };
}

/** Is this a run of main's own gate (a push, schedule or dispatch run on `main`): the only runs this file acts on. Pure. */
function isMainGateRun(run: CiRun): boolean {
  return run.branch === MAIN_BRANCH && MAIN_GATE_EVENTS.has(run.event);
}

/** The project whose GitHub remote is `repo` (`owner/name`, any case), or null. Pure. */
export function projectForRepo(projects: readonly Project[], repo: string): Project | null {
  const want = repo.toLowerCase();
  return projects.find((p) => repoOfProject(p)?.toLowerCase() === want) ?? null;
}

/** A project's GitHub `owner/name`, from its recorded git remote, or null. Pure. */
function repoOfProject(p: Pick<Project, "git_remote">): string | null {
  const info = p.git_remote ? parseRemote(p.git_remote) : null;
  return info ? `${info.org}/${info.repo}` : null;
}

/** The failed jobs of a run: a printable line, and the first audit failure (job and step) when there is one. */
interface FailedJobs {
  text: string;
  audit: { job: string; step: string | null } | null;
}

/** The jobs that failed in a run, over REST. A failed read is a named line and no audit, never a throw. */
async function failingJobs(rest: GithubRest, run: CiRun): Promise<FailedJobs> {
  try {
    const res = await rest.request<{
      jobs?: Array<{ name?: string; conclusion?: string | null; steps?: Array<{ name?: string; conclusion?: string | null }> }>;
    }>("GET", `/repos/${run.repo}/actions/runs/${run.runId}/jobs?per_page=100&filter=latest`);
    const failed = (res.jobs ?? []).filter((j) => j.conclusion && RED_CONCLUSIONS.has(j.conclusion));
    let audit: FailedJobs["audit"] = null;
    for (const j of failed) {
      // Steps after a failed one come back skipped, so the failed step is the one that broke the job.
      const step = (j.steps ?? []).find((s) => s.conclusion === "failure" && AUDIT_NAME.test(s.name ?? ""));
      if (step) audit = { job: j.name ?? "(unnamed)", step: step.name ?? null };
      else if (j.name && AUDIT_NAME.test(j.name)) audit = { job: j.name, step: null };
      if (audit) break;
    }
    const names = failed.map((j) => j.name ?? "(unnamed)");
    return { text: names.length ? names.join(", ") : "(no job reported a failure)", audit };
  } catch (err) {
    return { text: `(could not read the jobs: ${(err as Error).message})`, audit: null };
  }
}

/** The title of a repo and workflow's audit ticket: the exact text an open one is found by. Pure. */
function auditTitle(run: CiRun): string {
  return `main gate fails on audit: ${run.repo} · ${run.workflow}`;
}

/**
 * The open audit ticket for this repo and workflow in `project`, or a new high one. One transaction, so two
 * red runs at the same moment never file two. A ticket closed by hand is not open, so the next red files anew.
 */
async function auditTicket(store: Store, project: Project, run: CiRun, audit: NonNullable<FailedJobs["audit"]>): Promise<string> {
  const title = auditTitle(run);
  return store.txn("file the audit ticket", async (s) => {
    // sqlite's BEGIN IMMEDIATE already serialises writers; Postgres runs read committed, so lock the project row
    // to keep two runs from both missing the open ticket.
    if (s.kind === "postgres") {
      await (s.q.select({ id: s.t.project.id }).from(s.t.project).where(eq(s.t.project.id, project.id)) as unknown as { for(m: "update"): Promise<unknown> }).for("update");
    }
    const it = s.t.item;
    const open = (await s.q
      .select({ id: it.id })
      .from(it)
      .where(and(eq(it.project_id, project.id), eq(it.title, title), isNull(it.closed_at)))
      .limit(1)) as Array<{ id: string }>;
    if (open[0]) return open[0].id;
    const body = [
      `main's own gate failed on the dependency audit in ${run.repo}, so every PR in it stays red until main is fixed.`,
      "",
      `job:    ${audit.job}`,
      ...(audit.step ? [`step:   ${audit.step}`] : []),
      `run:    ${run.url}`,
      `commit: ${run.sha}`,
    ].join("\n");
    return createItem(s, { type: "task", title, body, projectId: project.id, priority: PRIORITY_HIGH });
  });
}

/** The note a red run sends. Pure. */
function redNote(run: CiRun, jobs: string, ticket: string | null): string {
  return [
    `main is red: ${run.repo} · ${run.workflow}`,
    `  conclusion: ${run.conclusion}`,
    `  commit:     ${run.sha.slice(0, 7)} ${run.subject}`,
    `  failed:     ${jobs}`,
    `  run:        ${run.url}`,
    ...(ticket ? [`  ticket:     ${ticket}`] : []),
    "",
    "A commit on main can be a combination no PR ran (a PR behind main merges without a re-run when nothing",
    "overlaps). Read the run, then fix it on a branch and its PR, or ticket it.",
  ].join("\n");
}

/** The one line a recovery sends. Pure. */
function greenNote(run: CiRun, told: number): string {
  return `main is green again: ${run.repo} · ${run.workflow} at ${run.sha.slice(0, 7)} (${told === 1 ? "the red run" : `${told} red runs`} before it now recovered) ${run.url}`;
}

// --- telling ------------------------------------------------------------------------------------------------

/** What one run did. `told` and `recovered` sent a note; `recorded` wrote a row with nobody to tell. */
export interface CiOutcome {
  runId: string;
  repo: string;
  workflow: string;
  conclusion: string | null;
  action: "told" | "recorded" | "recovered" | "already" | "ignored" | "failed";
  /** The agent row told (`sentinel-<team>`), or null. */
  target: string | null;
  /** Why, for every action but `told` and `recovered`. */
  reason: string | null;
}

/** One note for a team's sentinel inbox: the team, the text and the key that keeps a repeat to one row. */
export interface CiNote {
  team: string;
  body: string;
  clientKey: string;
}

export interface CiDeps {
  rest: GithubRest;
  /** Store a note in the sentinel's inbox. Default: `sendRoleMessage` on the store (or the `__setCiSend` seam). */
  send?: (note: CiNote) => Promise<void>;
}

/** Test seam: the inbox send every default path uses instead of `sendRoleMessage`. */
const sendSeam = defineSeam<((note: CiNote) => Promise<void>) | null>("ci-main.send", null);
export function __setCiSend(next: ((note: CiNote) => Promise<void>) | null): () => void {
  return sendSeam.set(next);
}

type Route = { kind: "inbox"; team: string; agentId: string } | { kind: "nobody"; reason: string } | { kind: "failed"; reason: string };

/** Where a repo's note goes: its project's team's sentinel inbox, or the named reason there is none. */
async function routeFor(store: Store, repo: string): Promise<Route> {
  const project = projectForRepo(await listProjects(store), repo);
  if (!project) return { kind: "nobody", reason: `${repo} is no ob project's git remote` };
  const route = await teamHandoffTarget({ ticket: repo, projectOf: async () => project.id, teamOf: storeTeamOf(store) });
  if (route.kind === "skip") return { kind: "nobody", reason: route.reason };
  if (route.kind === "failed") return { kind: "failed", reason: route.reason };
  return { kind: "inbox", team: route.target.team, agentId: route.target.agentId };
}

/** Store one note in the sentinel's inbox. Null on success, else why. */
async function sendNote(store: Store, deps: CiDeps, route: Extract<Route, { kind: "inbox" }>, body: string, clientKey: string): Promise<string | null> {
  const send =
    deps.send ??
    sendSeam.get() ??
    (async (n: CiNote) => {
      await sendRoleMessage(store, { team: n.team, role: "sentinel", from: "ci-main", kind: "message", body: n.body, clientKey: n.clientKey });
    });
  try {
    await send({ team: route.team, body, clientKey });
    return null;
  } catch (err) {
    return `the ${route.team} sentinel inbox did not take the note: ${(err as Error).message}`;
  }
}

const base = (run: CiRun) => ({ runId: run.runId, repo: run.repo, workflow: run.workflow, conclusion: run.conclusion });

/**
 * Act on one completed run: tell a red `main` once, or send one recovery line. Never throws for a failed send
 * or route: that is a `failed` outcome, and it leaves no row so the catch-up tries again.
 */
export async function handleRun(store: Store, run: CiRun, deps: CiDeps): Promise<CiOutcome> {
  if (!isMainGateRun(run)) return { ...base(run), action: "ignored", target: null, reason: `not a gate run (push, schedule or dispatch) on ${MAIN_BRANCH}` };
  if (run.conclusion && RED_CONCLUSIONS.has(run.conclusion)) return tellRed(store, run, deps);
  if (run.conclusion === "success") return recover(store, run, deps);
  return { ...base(run), action: "ignored", target: null, reason: `conclusion ${run.conclusion ?? "none"} is neither red nor green` };
}

async function tellRed(store: Store, run: CiRun, deps: CiDeps): Promise<CiOutcome> {
  const t = store.t.ciMainNotice;
  // A run already told stops here: the hourly catch-up re-reads every red run.
  const told = (await store.q.select({ run_id: t.run_id }).from(t).where(eq(t.run_id, run.runId))) as Array<{ run_id: string }>;
  if (told.length > 0) return { ...base(run), action: "already", target: null, reason: `run ${run.runId} was already told` };
  const route = await routeFor(store, run.repo);
  if (route.kind === "failed") return { ...base(run), action: "failed", target: null, reason: route.reason };
  // Claim the run first: a second delivery (or the catch-up running at the same moment) finds the row and stops.
  const claimed = (await store.q
    .insert(t)
    .values({
      run_id: run.runId,
      repo: run.repo,
      workflow_id: run.workflowId,
      workflow: run.workflow,
      conclusion: run.conclusion ?? "",
      sha: run.sha,
      run_url: run.url,
      target: route.kind === "inbox" ? route.agentId : null,
      told_at: nowIso(),
      recovered_at: null,
    })
    .onConflictDoNothing()
    .returning({ run_id: t.run_id })) as Array<{ run_id: string }>;
  if (claimed.length === 0) return { ...base(run), action: "already", target: null, reason: `run ${run.runId} was already told` };
  // An audit failure files (or names) the repo's open audit ticket, whether or not a team is told.
  const project = projectForRepo(await listProjects(store), run.repo);
  const jobs = project ? await failingJobs(deps.rest, run) : null;
  let ticket: string | null = null;
  if (project && jobs?.audit) {
    try {
      const ticketId = await auditTicket(store, project, run, jobs.audit);
      await store.q.update(t).set({ ticket_id: ticketId }).where(eq(t.run_id, run.runId));
      const row = await getItem(store, ticketId);
      ticket = row ? displayRef(row) : ticketId;
    } catch (err) {
      // Leave no claim behind, so the catch-up tries this run again.
      await store.q.delete(t).where(eq(t.run_id, run.runId));
      return { ...base(run), action: "failed", target: null, reason: `could not file the audit ticket: ${(err as Error).message}` };
    }
  }
  if (route.kind === "nobody") return { ...base(run), action: "recorded", target: null, reason: route.reason };
  const note = redNote(run, (jobs ?? (await failingJobs(deps.rest, run))).text, ticket);
  const failed = await sendNote(store, deps, route, note, `ob-ci-red-${run.runId}`);
  if (failed !== null) {
    await store.q.delete(t).where(eq(t.run_id, run.runId));
    return { ...base(run), action: "failed", target: route.agentId, reason: failed };
  }
  return { ...base(run), action: "told", target: route.agentId, reason: null };
}

async function recover(store: Store, run: CiRun, deps: CiDeps): Promise<CiOutcome> {
  const t = store.t.ciMainNotice;
  const open = (await store.q
    .select({ run_id: t.run_id, target: t.target })
    .from(t)
    .where(and(eq(t.repo, run.repo), eq(t.workflow_id, run.workflowId), isNull(t.recovered_at)))) as Array<{ run_id: string; target: string | null }>;
  // Only failures up to this run recover: a green delivery that arrives late must not clear a newer red. The same
  // run id counts: a re-run ("Re-run failed jobs") keeps the id and only raises run_attempt, so a green with the
  // told run's own id is that run passing on a later attempt.
  const older = open.filter((r) => Number(r.run_id) <= Number(run.runId)).map((r) => r.run_id);
  if (older.length === 0) return { ...base(run), action: "ignored", target: null, reason: "no told failure is waiting for this green" };
  const now = nowIso();
  const mine = ((await store.q
    .update(t)
    .set({ recovered_at: now })
    .where(and(inArray(t.run_id, older), isNull(t.recovered_at)))
    .returning({ run_id: t.run_id, target: t.target, ticket_id: t.ticket_id })) as Array<{ run_id: string; target: string | null; ticket_id: string | null }>);
  if (mine.length === 0) return { ...base(run), action: "already", target: null, reason: "another delivery already recovered it" };
  // Green notes on each audit ticket the recovered runs named, once the recovery is final, and never closes it.
  const noteTickets = async (): Promise<void> => {
    for (const id of new Set(mine.map((r) => r.ticket_id).filter((x): x is string => x !== null))) {
      const item = await getItem(store, id);
      if (item && !item.closed_at) await appendNote(store, id, `main is green again at ${run.sha.slice(0, 7)}: ${run.url}`);
    }
  };
  if (!mine.some((r) => r.target !== null)) {
    await noteTickets();
    return { ...base(run), action: "recovered", target: null, reason: "nobody was told the red, so nobody is told the green" };
  }
  const route = await routeFor(store, run.repo);
  if (route.kind !== "inbox") {
    await noteTickets();
    return { ...base(run), action: "recovered", target: null, reason: route.reason };
  }
  const undo = async () => {
    await store.q.update(t).set({ recovered_at: null }).where(inArray(t.run_id, mine.map((r) => r.run_id)));
  };
  const failed = await sendNote(store, deps, route, greenNote(run, mine.length), `ob-ci-green-${run.runId}`);
  if (failed !== null) {
    await undo();
    return { ...base(run), action: "failed", target: route.agentId, reason: failed };
  }
  await noteTickets();
  return { ...base(run), action: "recovered", target: route.agentId, reason: null };
}

// --- the receiver -------------------------------------------------------------------------------------------

export interface WebhookRequest {
  event: string | null;
  delivery: string | null;
  signature: string | null;
  body: string;
}

/** What the receiver answers, and the work it leaves to run after the answer (GitHub waits 10 s at most). */
export interface WebhookResult {
  status: 200 | 202 | 400 | 401 | 503;
  body: Record<string, unknown>;
  /** The run to act on after answering, when there is one. */
  run: CiRun | null;
}

/**
 * Check, record and classify one delivery. Records nothing unless the signature is good. A delivery id seen
 * before answers 200 and does nothing (GitHub's redelivery). A `workflow_run` completed comes back as `run` for
 * the caller to hand to `handleRun` once the answer is sent.
 */
export async function receiveWebhook(store: Store, req: WebhookRequest, secret: string | null): Promise<WebhookResult> {
  if (secret === null) {
    return { status: 503, body: { error: { code: "api_disabled", message: `the webhook secret is not set on this host: ob secret set ${WEBHOOK_SECRET_NAME}` } }, run: null };
  }
  if (!verifyWebhookSignature(secret, req.body, req.signature)) {
    return { status: 401, body: { error: { code: "unauthorized", message: "a valid X-Hub-Signature-256 is required" } }, run: null };
  }
  if (!req.delivery || !req.event) {
    return { status: 400, body: { error: { code: "invalid_request", message: "X-GitHub-Delivery and X-GitHub-Event are required" } }, run: null };
  }
  let payload: { action?: string; zen?: string; workflow_run?: RawRun; repository?: { full_name?: string } };
  try {
    payload = JSON.parse(req.body);
  } catch {
    return { status: 400, body: { error: { code: "invalid_request", message: "the body is not JSON" } }, run: null };
  }
  const t = store.t.githubDelivery;
  const now = nowIso();
  const fresh = (await store.q
    .insert(t)
    .values({ delivery_id: req.delivery, event: req.event, received_at: now })
    .onConflictDoNothing()
    .returning({ delivery_id: t.delivery_id })) as Array<{ delivery_id: string }>;
  if (fresh.length === 0) return { status: 200, body: { delivery: req.delivery, duplicate: true }, run: null };

  const repo = payload.repository?.full_name ?? null;
  const run = req.event === "workflow_run" && payload.workflow_run ? ciRunFrom(payload.workflow_run, repo ?? undefined) : null;
  await recordEventFor(store, {
    ts: now,
    source: "github",
    type: `webhook:${req.event}`,
    payload: {
      delivery: req.delivery,
      action: payload.action ?? null,
      repo,
      ...(run ? { run_id: run.runId, workflow: run.workflow, branch: run.branch, run_event: run.event, conclusion: run.conclusion, sha: run.sha } : {}),
    },
  });
  if (req.event === "ping") return { status: 200, body: { delivery: req.delivery, ping: true }, run: null };
  const act = run !== null && payload.action === "completed" && isMainGateRun(run);
  return { status: 202, body: { delivery: req.delivery, event: req.event, acting: act }, run: act ? run : null };
}

// --- the catch-up: `ob ci main` -----------------------------------------------------------------------------

/** One project's latest completed gate runs on `main`, one per workflow, newest first. */
export interface CiMainReport {
  project: string;
  repo: string | null;
  runs: CiRun[];
  /** A named line instead of runs: no remote, no runs on main, or a read that failed. */
  note: string | null;
  /** True when the read failed (the job exits 1). */
  error: boolean;
}

/** Latest completed gate run (push, schedule or dispatch) per workflow on `main` for one repo. GitHub takes one event per query, so the events are filtered here. */
async function latestMainRuns(rest: GithubRest, repo: string): Promise<CiRun[]> {
  const res = await rest.request<{ workflow_runs?: RawRun[] }>(
    "GET",
    `/repos/${repo}/actions/runs?branch=${MAIN_BRANCH}&status=completed&per_page=100`,
  );
  const seen = new Set<string>();
  const out: CiRun[] = [];
  for (const raw of res.workflow_runs ?? []) {
    const run = ciRunFrom(raw, repo);
    if (!isMainGateRun(run) || seen.has(run.workflowId)) continue;
    seen.add(run.workflowId);
    out.push(run);
  }
  return out;
}

/** Every project (or one), read in parallel. */
export async function ciMainList(store: Store, rest: GithubRest, opts: { project?: string } = {}): Promise<CiMainReport[]> {
  let projects = await listProjects(store);
  if (opts.project) {
    projects = projects.filter((p) => p.id === opts.project || p.name === opts.project);
    if (projects.length === 0) throw new AppError(`no project '${opts.project}'`);
  }
  return Promise.all(
    projects.map(async (p): Promise<CiMainReport> => {
      const repo = repoOfProject(p);
      if (!repo) return { project: p.id, repo: null, runs: [], note: `no GitHub remote recorded (ob project edit ${p.id} --remote <url>)`, error: false };
      try {
        const runs = await latestMainRuns(rest, repo);
        return { project: p.id, repo, runs, note: runs.length ? null : `no runs on ${MAIN_BRANCH}`, error: false };
      } catch (err) {
        return { project: p.id, repo, runs: [], note: `could not read: ${(err as Error).message}`, error: true };
      }
    }),
  );
}

/** `ob ci main --notify`: list, then act on each latest run, so a delivery the receiver missed is caught up. */
export async function ciMainNotify(
  store: Store,
  deps: CiDeps,
  opts: { project?: string } = {},
): Promise<{ reports: CiMainReport[]; outcomes: CiOutcome[] }> {
  const reports = await ciMainList(store, deps.rest, opts);
  const outcomes: CiOutcome[] = [];
  for (const r of reports) for (const run of r.runs) outcomes.push(await handleRun(store, run, deps));
  return { reports, outcomes };
}

/** Printed form of the list. Pure. */
export function renderCiMain(reports: readonly CiMainReport[]): string {
  const lines: string[] = [];
  for (const r of reports) {
    if (r.note) {
      lines.push(`${r.project}: ${r.note}`);
      continue;
    }
    lines.push(`${r.project} (${r.repo})`);
    for (const run of r.runs) {
      lines.push(`  ${run.workflow.padEnd(20)} ${(run.conclusion ?? "none").padEnd(16)} ${run.sha.slice(0, 7)}  ${run.url}`);
    }
  }
  return lines.length ? lines.join("\n") : "no projects";
}

/** Printed form of what `--notify` did, skipping the runs it had nothing to do for. Pure. */
export function renderCiOutcomes(outcomes: readonly CiOutcome[]): string {
  const acted = outcomes.filter((o) => o.action !== "ignored" && o.action !== "already");
  if (acted.length === 0) return "notify: nothing to send";
  return acted
    .map((o) => `notify: ${o.action} ${o.repo} · ${o.workflow} run ${o.runId}${o.target ? ` -> ${o.target}` : ""}${o.reason ? `: ${o.reason}` : ""}`)
    .join("\n");
}

// --- alerts -------------------------------------------------------------------------------------------------

export interface OpenNotice {
  run_id: string;
  repo: string;
  workflow_id: string;
  workflow: string;
  conclusion: string;
  sha: string | null;
  run_url: string | null;
  target: string | null;
  told_at: string;
}

/** Every told red run not yet recovered, oldest first. */
export async function openCiNotices(store: Store): Promise<OpenNotice[]> {
  const t = store.t.ciMainNotice;
  const rows = (await store.q
    .select({
      run_id: t.run_id,
      repo: t.repo,
      workflow_id: t.workflow_id,
      workflow: t.workflow,
      conclusion: t.conclusion,
      sha: t.sha,
      run_url: t.run_url,
      target: t.target,
      told_at: t.told_at,
    })
    .from(t)
    .where(isNull(t.recovered_at))) as OpenNotice[];
  return rows.sort((a, b) => a.told_at.localeCompare(b.told_at) || Number(a.run_id) - Number(b.run_id));
}

// --- hooks: `ob github hooks` -------------------------------------------------------------------------------

export interface HookPlanRow {
  project: string;
  repo: string | null;
  /** ok · create · fix · skip (no remote) · error (the read failed). After `--yes`: created · fixed · failed. */
  action: "ok" | "create" | "fix" | "skip" | "error" | "created" | "fixed" | "failed";
  hookId: number | null;
  detail: string | null;
}

interface RawHook {
  id?: number;
  active?: boolean;
  events?: string[];
  config?: { url?: string; content_type?: string };
}

/** What is wrong with an existing hook, or null when it is right. Pure. */
function hookProblems(hook: RawHook): string | null {
  const problems: string[] = [];
  const events = new Set(hook.events ?? []);
  const missing = HOOK_EVENTS.filter((e) => !events.has(e));
  if (missing.length) problems.push(`missing events ${missing.join(", ")}`);
  if (hook.active === false) problems.push("inactive");
  if (hook.config?.content_type !== "json") problems.push(`content type ${hook.config?.content_type ?? "unset"}, not json`);
  return problems.length ? problems.join("; ") : null;
}

/** Per project with a GitHub remote, whether its hook to `url` exists and is right. Reads only. */
export async function hooksPlan(store: Store, rest: GithubRest, webhookUrl?: string): Promise<HookPlanRow[]> {
  const url = webhookUrl ?? (await githubWebhookUrl(store));
  const projects = await listProjects(store);
  return Promise.all(
    projects.map(async (p): Promise<HookPlanRow> => {
      const repo = repoOfProject(p);
      if (!repo) return { project: p.id, repo: null, action: "skip", hookId: null, detail: "no GitHub remote recorded" };
      try {
        const hooks = await rest.request<RawHook[]>("GET", `/repos/${repo}/hooks?per_page=100`);
        const hook = (hooks ?? []).find((h) => h.config?.url === url);
        if (!hook) return { project: p.id, repo, action: "create", hookId: null, detail: `events ${HOOK_EVENTS.join(", ")}` };
        const problems = hookProblems(hook);
        return { project: p.id, repo, action: problems ? "fix" : "ok", hookId: hook.id ?? null, detail: problems };
      } catch (err) {
        return { project: p.id, repo, action: "error", hookId: null, detail: (err as Error).message };
      }
    }),
  );
}

/** Create or fix each hook the plan names. `secret` is the webhook secret; it goes in the request body only. */
export async function hooksApply(store: Store, rest: GithubRest, secret: string, webhookUrl?: string): Promise<HookPlanRow[]> {
  const url = webhookUrl ?? (await githubWebhookUrl(store));
  const plan = await hooksPlan(store, rest, url);
  const body = { name: "web", active: true, events: [...HOOK_EVENTS], config: { url, content_type: "json", secret, insecure_ssl: "0" } };
  const out: HookPlanRow[] = [];
  for (const row of plan) {
    if (row.action !== "create" && row.action !== "fix") {
      out.push(row);
      continue;
    }
    try {
      if (row.action === "create") {
        const made = await rest.request<{ id?: number }>("POST", `/repos/${row.repo}/hooks`, body);
        out.push({ ...row, action: "created", hookId: made?.id ?? null });
      } else {
        await rest.request("PATCH", `/repos/${row.repo}/hooks/${row.hookId}`, body);
        out.push({ ...row, action: "fixed" });
      }
    } catch (err) {
      out.push({ ...row, action: "failed", detail: (err as Error).message });
    }
  }
  return out;
}

/** Printed form of a plan or its result. Pure. */
export function renderHooks(rows: readonly HookPlanRow[], dryRun: boolean): string {
  const word: Record<HookPlanRow["action"], string> = {
    ok: "ok",
    create: "would create",
    fix: "would fix",
    skip: "skip",
    error: "could not read",
    created: "created",
    fixed: "fixed",
    failed: "FAILED",
  };
  const lines = rows.map((r) => `${r.project.padEnd(18)} ${(r.repo ?? "-").padEnd(40)} ${word[r.action]}${r.detail ? `: ${r.detail}` : ""}`);
  const pending = rows.filter((r) => r.action === "create" || r.action === "fix").length;
  if (dryRun) lines.push(pending ? `dry run: ${pending} hook(s) to create or fix; nothing changed. Run again with --yes to apply.` : "dry run: nothing to change.");
  return lines.join("\n");
}
