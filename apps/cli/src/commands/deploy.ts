// ob 582: what is deployed, per target -- the ob answer to "is that SHA actually serving?".
//
// Today the only record of a deploy is journalctl on the API host (`ob-deploy: deployed <sha>`). This module
// keeps ONE row per deploy target (live omnislash-web on the API host, the ob 581 test/dev instance, ...) with
// the LATEST outcome, so `ob deploy status` answers the question without grepping a log. The writer is
// the server's deploy script (and the 581 web-dev push): a successful deploy, a no-op ("already at
// SHA" -- still refreshed so what's live cannot go stale), a rollback (result=rolled-back, sha = the
// SHA restored), and a refusal (result=refused, sha = the SHA still serving).
import type { Database } from "bun:sqlite";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import type { Ctx } from "../ctx.ts";
import { asStore, type Store } from "../db/store.ts";
import { nowIso } from "../db.ts";
import { AppError, UsageError } from "../errors.ts";
import { print } from "../output.ts";

export const DEPLOY_RESULTS = ["ok", "rolled-back", "refused"] as const;
type DeployResult = (typeof DEPLOY_RESULTS)[number];

export interface DeployRow {
  target: string;
  host: string;
  unit: string;
  sha: string;
  at: string;
  result: DeployResult;
}

export async function listDeploys(db: Database | Store): Promise<DeployRow[]> {
  const store = asStore(db);
  const rows = await store.q.select().from(store.t.deploy).orderBy(asc(store.t.deploy.target));
  return rows as DeployRow[];
}

// --- the smoke result per deployed revision ---
// The smoke runner (apps/ob-dashboard/smoke/run.ts) exits 0 pass, 2 fail, 1 error; `skipped` is a run that
// could not start (no Chrome, say) and names why in its step. One row per (target, sha); `ob deploy status`
// reads the row for each target's current sha. A failed smoke never changes the deploy row or rolls back.
const SMOKE_RESULTS = ["pass", "fail", "error", "skipped"] as const;
type SmokeResult = (typeof SMOKE_RESULTS)[number];
/** The stored report is the runner's redacted JSON; longer than this is refused, never cut. */
export const SMOKE_REPORT_MAX_BYTES = 16 * 1024;

interface DeploySmokeRow {
  target: string;
  sha: string;
  result: SmokeResult;
  failed_step: string | null;
  report: string | null;
  at: string;
}

/** What `status` shows per target: the smoke row for the target's current sha, or null. */
interface DeploySmokeStatus {
  result: SmokeResult;
  failed_step: string | null;
  at: string;
  verified: boolean;
}

type DeployStatusRow = DeployRow & { smoke: DeploySmokeStatus | null };

interface RecordSmokeInput {
  target: string;
  sha: string;
  result: string;
  step?: string | undefined;
  report?: string | undefined;
  at?: string | undefined;
}

/** Every rule a smoke record must meet, shared by the CLI, the client and the server. Null when it is fine. */
export function smokeInputProblem(input: RecordSmokeInput): string | null {
  if (!(SMOKE_RESULTS as readonly string[]).includes(input.result)) {
    return `--result must be one of ${SMOKE_RESULTS.join("|")}, not '${input.result}'`;
  }
  if (input.result === "pass" && input.step !== undefined) return "--step names a failed or skipped step, so a pass takes none";
  if (input.result === "skipped" && !input.step?.trim()) return "--result skipped needs --step naming why (for example no-chrome)";
  if (input.at !== undefined && canonicalDeployAt(input.at) === null) return `--at must be an ISO date, not '${input.at}'`;
  if (input.report !== undefined) {
    const bytes = Buffer.byteLength(input.report, "utf8");
    if (bytes > SMOKE_REPORT_MAX_BYTES) {
      return `the smoke report is ${bytes} bytes; the most it may be is ${SMOKE_REPORT_MAX_BYTES}`;
    }
  }
  return null;
}

/**
 * Same ordering rule as recordDeploy: an older `at` for the same (target, sha) is a no-op. `applied` says whether
 * this write is the stored row, so the caller can say "ignored" without guessing.
 */
export async function recordSmoke(
  db: Database | Store,
  input: RecordSmokeInput,
): Promise<{ smoke: DeploySmokeRow; applied: boolean }> {
  const problem = smokeInputProblem(input);
  if (problem !== null) throw new UsageError(problem);
  const store = asStore(db);
  const at = input.at === undefined ? nowIso() : (canonicalDeployAt(input.at) as string);
  const t = store.t.deploySmoke;
  await store.q
    .insert(t)
    .values({
      target: input.target,
      sha: input.sha,
      result: input.result,
      failed_step: input.step ?? null,
      report: input.report ?? null,
      at,
    })
    .onConflictDoUpdate({
      target: [t.target, t.sha],
      set: {
        result: sql`excluded.result`,
        failed_step: sql`excluded.failed_step`,
        report: sql`excluded.report`,
        at: sql`excluded.at`,
      },
      setWhere: sql`excluded.at >= ${t.at}`,
    });
  const [row] = await store.q.select().from(t).where(and(eq(t.target, input.target), eq(t.sha, input.sha)));
  const smoke = row as DeploySmokeRow;
  const applied = smoke.at === at && smoke.result === input.result && smoke.failed_step === (input.step ?? null) &&
    smoke.report === (input.report ?? null);
  return { smoke, applied };
}

function smokeStatus(row: Omit<DeploySmokeRow, "report"> | undefined): DeploySmokeStatus | null {
  if (!row) return null;
  return { result: row.result, failed_step: row.failed_step, at: row.at, verified: row.result === "pass" };
}

/** The deploy rows, each with the smoke row for the sha it serves. */
export async function listDeployStatus(db: Database | Store): Promise<DeployStatusRow[]> {
  const store = asStore(db);
  const rows = await listDeploys(store);
  const t = store.t.deploySmoke;
  // Only the served shas, and never the reports: status needs one small row per target.
  const shas = [...new Set(rows.map((r) => r.sha))];
  const smokes = shas.length === 0
    ? []
    : ((await store.q
        .select({ target: t.target, sha: t.sha, result: t.result, failed_step: t.failed_step, at: t.at })
        .from(t)
        .where(inArray(t.sha, shas))) as Omit<DeploySmokeRow, "report">[]);
  return rows.map((r) => ({
    ...r,
    smoke: smokeStatus(smokes.find((s) => s.target === r.target && s.sha === r.sha && (r.result !== "ok" || s.at >= r.at))),
  }));
}

/** `verified`, `not verified (fail: login)`, or `not verified` with no row. */
function renderSmoke(smoke: DeploySmokeStatus | null | undefined): string {
  if (!smoke) return "not verified";
  if (smoke.verified) return "verified";
  return `not verified (${smoke.result}${smoke.failed_step ? `: ${smoke.failed_step}` : ""})`;
}

export interface RecordDeployInput {
  target: string;
  host: string;
  unit: string;
  sha: string;
  at?: string | undefined;
  result: DeployResult;
}

/**
 * OB-1926: `at` is the ordering key for recordDeploy, compared as text, so it must be one canonical ISO form.
 * Returns the instant as toISOString() prints it, or null when it is not a date at all.
 */
export function canonicalDeployAt(at: string): string | null {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * OB-1926: an older write never overwrites a newer row. ob-deploy.sh passes `--at` with the moment it DECIDED
 * (before the restart and the record retries), so an `ok` decided before an API kick's `refused` cannot land on
 * top of it. A write whose `at` is older than the stored one is a silent no-op; equal or newer applies.
 */
export async function recordDeploy(db: Database | Store, input: RecordDeployInput): Promise<void> {
  const store = asStore(db);
  const at = input.at === undefined ? nowIso() : canonicalDeployAt(input.at);
  if (at === null) throw new Error(`deploy record: --at '${input.at}' is not a date`);
  await store.q
    .insert(store.t.deploy)
    .values({ ...input, at })
    .onConflictDoUpdate({
      target: store.t.deploy.target,
      set: {
        host: sql`excluded.host`,
        unit: sql`excluded.unit`,
        sha: sql`excluded.sha`,
        at: sql`excluded.at`,
        result: sql`excluded.result`,
      },
      setWhere: sql`excluded.at >= ${store.t.deploy.at}`,
    });
}

export function renderDeploys(rows: (DeployRow & { smoke?: DeploySmokeStatus | null })[]): string {
  if (rows.length === 0) return "no deploys recorded yet — ob-deploy.sh writes the first row on its next run";
  return rows
    .map(
      (r) =>
        `${r.target.padEnd(10)} ${r.host.padEnd(8)} ${r.unit.padEnd(22)} ${r.sha}  ${r.at}  ${r.result.padEnd(11)}  ${renderSmoke(r.smoke)}`,
    )
    .join("\n");
}

/**
 * The target this product's deploys are recorded under. `live` stays the other API host's row; both hosts share the
 * deploy table, so a kick here never writes it. The API host reads the env, and so does the `--ssh` client.
 */
const DEPLOY_TARGET_ENV = "OMNISLASH_DEPLOY_TARGET";
const DEFAULT_DEPLOY_TARGET = "omnislash";

export function deployTarget(env: Record<string, string | undefined> = process.env): string {
  return env[DEPLOY_TARGET_ENV] || DEFAULT_DEPLOY_TARGET;
}

/**
 * The `--ssh` last resort's destination: the deploy user on the API host (for example `omnislash@<api host>`).
 * Never guessed: unset, `--ssh` is a usage error that names the env.
 */
const DEPLOY_SSH_HOST_ENV = "OMNISLASH_DEPLOY_SSH_HOST";

export function deploySshHost(env: Record<string, string | undefined> = process.env): string {
  const host = env[DEPLOY_SSH_HOST_ENV];
  if (!host) {
    throw new UsageError(
      `deploy run --ssh needs ${DEPLOY_SSH_HOST_ENV}: the ssh destination of the deploy user on the API host (for example omnislash@<api host>)`,
    );
  }
  // ssh would read it as an option (`-oProxyCommand=...` runs a command here), not as a host.
  if (host.startsWith("-")) throw new UsageError(`${DEPLOY_SSH_HOST_ENV} starts with '-', which ssh reads as an option: set it to a host`);
  return host;
}

/**
 * The pin reaches a remote shell (the `--ssh` last resort) and the server's request file (the API kick),
 * so it must be a commit id and nothing else. Client and server both check it.
 */
export const DEPLOY_SHA_RE = /^[0-9a-f]{7,40}$/;

/** The API host's deploy unit, and the request file it reads its pin from (the unit takes no argument). */
export const DEPLOY_UNIT = "omnislash-deploy.service";
export const DEFAULT_DEPLOY_REQUEST_FILE = "/var/lib/omnislash/deploy-request";
/** Exactly the server's sudoers line for the deploy unit: sudoers matches the whole command line. */
export const DEPLOY_START_ARGV = ["sudo", "-n", "/usr/bin/systemctl", "start", "--no-block", DEPLOY_UNIT] as const;

/**
 * The `--ssh` kick does what the API kick does, so both start the one deploy script: write the request file
 * (empty for no pin, private, swapped in whole) and start the unit with the sudoers line, without waiting.
 */
export function liveDeploySshArgv(host: string, sha?: string): readonly string[] {
  const f = DEFAULT_DEPLOY_REQUEST_FILE;
  const write = sha === undefined ? `: > ${f}.tmp` : `printf '%s\\n' ${sha} > ${f}.tmp`;
  return [
    "ssh",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    host,
    `umask 077 && ${write} && mv ${f}.tmp ${f} && ${DEPLOY_START_ARGV.join(" ")}`,
  ];
}

export const LIVE_DEPLOY_UNKNOWN = {
  host: "api-host",
  unit: "omnislash-api.service",
  sha: "unknown",
} as const;

export type LiveDeploySsh = (argv: readonly string[]) => { code: number };

export function defaultLiveDeploySsh(argv: readonly string[]): { code: number } {
  const p = Bun.spawnSync({ cmd: [...argv], stdout: "ignore", stderr: "pipe" });
  return { code: p.exitCode ?? 1 };
}

/** The deploy target's row, for `ob status`, when its last attempt was not ok. */
export function notOkLiveDeploy(rows: DeployRow[]): DeployRow | null {
  const live = rows.find((r) => r.target === deployTarget());
  if (!live || live.result === "ok") return null;
  return live;
}

/** The one ssh kick, for the store path and the API client alike. */
export async function runLiveDeploy(opts: {
  list: () => Promise<DeployRow[]>;
  record: (input: RecordDeployInput) => Promise<void>;
  ssh: LiveDeploySsh;
  host: string;
  target: string;
  /** Deploy exactly this commit, or refuse on the server. Validated before it reaches argv. */
  sha?: string | undefined;
}): Promise<{ kicked: true } | { kicked: false; recorded: RecordDeployInput }> {
  const sshResult = opts.ssh(liveDeploySshArgv(opts.host, opts.sha));
  if (sshResult.code === 0) return { kicked: true };
  return { kicked: false, recorded: await recordLiveRefused(opts) };
}

/** A kick that never started: the target stays on what it was serving, so the refusal keeps that row's host/unit/sha. */
export async function recordLiveRefused(opts: {
  list: () => Promise<DeployRow[]>;
  record: (input: RecordDeployInput) => Promise<void>;
  target: string;
}): Promise<RecordDeployInput> {
  const last = (await opts.list()).find((r) => r.target === opts.target);
  const recorded: RecordDeployInput = {
    target: opts.target,
    host: last?.host ?? LIVE_DEPLOY_UNKNOWN.host,
    unit: last?.unit ?? LIVE_DEPLOY_UNKNOWN.unit,
    sha: last?.sha ?? LIVE_DEPLOY_UNKNOWN.sha,
    result: "refused",
  };
  await opts.record(recorded);
  return recorded;
}

async function cmdDeployRun(ctx: Ctx): Promise<void> {
  const db = ctx.store ?? ctx.db;
  const pin = ctx.flags.sha;
  if (pin !== undefined && (typeof pin !== "string" || !DEPLOY_SHA_RE.test(pin))) {
    throw new UsageError(`deploy run --sha must be a commit id (7-40 lowercase hex), not '${String(pin)}'`);
  }
  const host = deploySshHost();
  const target = deployTarget();
  const outcome = await runLiveDeploy({
    list: () => listDeploys(db),
    record: (input) => recordDeploy(db, input),
    ssh: ctx.deploySsh ?? defaultLiveDeploySsh,
    host,
    target,
    sha: pin,
  });
  if (!outcome.kicked) {
    throw new AppError(`ssh to ${host} failed; recorded refused for ${target}`);
  }
  if (ctx.mode === "json") {
    print(JSON.stringify({ kicked: true, target, ...(pin === undefined ? {} : { sha: pin }) }));
  } else if (ctx.mode !== "quiet") {
    print(`${target} deploy kicked over ssh${pin === undefined ? "" : `, pinned to ${pin}`}`);
  }
}

/**
 * `ob deploy status` / `ob deploy record --target <t> --host <h> --unit <u> --sha <s> --result
 * <ok|rolled-back|refused> [--at <iso>]` / `ob deploy run [--sha <sha>]`. The read is the one-liner
 * answer to "what is actually serving right now"; the write is what the deploy scripts call, never a
 * human guessing. `run` starts the API host's deploy unit fire-and-forget and returns; `--sha` pins it
 * to one commit, which the server enforces by refusing anything else. An API client kicks through
 * POST /deploys/run (api/deploy-kick.ts); this store-backed path is the machine with no API, and it goes over
 * ssh to `OMNISLASH_DEPLOY_SSH_HOST`, starting the same unit.
 */
export async function cmdDeploy(ctx: Ctx): Promise<void> {
  const sub = ctx.args[0];
  if (sub === "record") {
    await cmdDeployRecord(ctx);
    return;
  }
  if (sub === "run") {
    await cmdDeployRun(ctx);
    return;
  }
  if (sub === "smoke") {
    await cmdDeploySmoke(ctx);
    return;
  }
  if (sub !== undefined && sub !== "status") {
    throw new UsageError(`unknown deploy subcommand '${sub}' (status|record|run|smoke)`);
  }
  const rows = await listDeployStatus(ctx.store ?? ctx.db);
  if (ctx.mode === "json") {
    print(JSON.stringify(rows, null, 2));
  } else if (ctx.mode === "quiet") {
    print(rows.map((r) => r.target).join("\n"));
  } else {
    print(renderDeploys(rows));
  }
}

function required(ctx: Ctx, name: keyof typeof ctx.flags): string | null {
  const value = ctx.flags[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function cmdDeployRecord(ctx: Ctx): Promise<void> {
  const labels = ["target", "host", "unit", "sha", "result"] as const;
  const missing = labels.filter((l) => required(ctx, l) === null);
  if (missing.length > 0) {
    throw new UsageError(`deploy record requires ${missing.map((l) => `--${l}`).join(" ")}`);
  }
  const target = ctx.flags.target as string;
  const host = ctx.flags.host as string;
  const unit = ctx.flags.unit as string;
  const sha = ctx.flags.sha as string;
  const result = ctx.flags.result as string;
  if (!(DEPLOY_RESULTS as readonly string[]).includes(result)) {
    throw new UsageError(`--result must be one of ${DEPLOY_RESULTS.join("|")}, not '${result}'`);
  }
  const at = typeof ctx.flags.at === "string" && ctx.flags.at.length > 0 ? ctx.flags.at : undefined;
  if (at !== undefined && canonicalDeployAt(at) === null) throw new UsageError(`--at must be an ISO date, not '${at}'`);
  const db = ctx.store ?? ctx.db;
  await recordDeploy(db, { target, host, unit, sha, at, result: result as DeployResult });
  if (ctx.mode !== "quiet") {
    // OB-1926: print what is stored, so a write ignored as older than the row says so.
    const row = (await listDeploys(db)).find((r) => r.target === target);
    print(
      row && row.sha === sha && row.result === result
        ? `recorded ${result} for ${target} @ ${sha.slice(0, 8)}`
        : `ignored: the ${target} row is newer (${row?.result} @ ${row?.sha.slice(0, 8)}, ${row?.at})`,
    );
  }
}
/** The flags of `ob deploy smoke record`, read and checked the same way in local and API mode. */
export function smokeInputFromFlags(args: readonly string[], flags: Record<string, unknown>): RecordSmokeInput {
  if (args[1] !== "record") throw new UsageError(`unknown deploy smoke subcommand '${args[1] ?? ""}' (record)`);
  const flag = (name: string): string | undefined => {
    const v = flags[name];
    return typeof v === "string" && v.length > 0 ? v : undefined;
  };
  const target = flag("target");
  const sha = flag("sha");
  const result = flag("result");
  const missing = [["target", target], ["sha", sha], ["result", result]].filter(([, v]) => v === undefined);
  if (missing.length > 0) {
    throw new UsageError(`deploy smoke record requires ${missing.map(([l]) => `--${l}`).join(" ")}`);
  }
  const reportFile = flag("report-file");
  let report: string | undefined;
  if (reportFile !== undefined) {
    try {
      report = readFileSync(reportFile, "utf8");
    } catch (e) {
      throw new UsageError(`--report-file ${reportFile}: ${(e as Error).message}`);
    }
  }
  const input: RecordSmokeInput = { target: target!, sha: sha!, result: result!, step: flag("step"), report, at: flag("at") };
  const problem = smokeInputProblem(input);
  if (problem !== null) throw new UsageError(problem);
  return input;
}

/** What `smoke record` prints: the row as stored, so an older write says it was ignored. */
export function renderSmokeRecorded(row: DeploySmokeRow, applied: boolean): string {
  const short = `${row.target} @ ${row.sha.slice(0, 8)}`;
  return applied
    ? `recorded smoke ${row.result}${row.failed_step ? ` (${row.failed_step})` : ""} for ${short}`
    : `ignored: the smoke row for ${short} is newer (${row.result}, ${row.at})`;
}

async function cmdDeploySmoke(ctx: Ctx): Promise<void> {
  const input = smokeInputFromFlags(ctx.args, ctx.flags as Record<string, unknown>);
  const { smoke, applied } = await recordSmoke(ctx.store ?? ctx.db, input);
  if (ctx.mode === "json") print(JSON.stringify(smoke, null, 2));
  else if (ctx.mode !== "quiet") print(renderSmokeRecorded(smoke, applied));
}
