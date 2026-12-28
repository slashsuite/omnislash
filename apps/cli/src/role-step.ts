// A team role's planned next steps (`ob role next`). A step is one line the role means to do. It outlives the run
// that wrote it: the start brief lists every open step, and `ob role tick` wakes the role with the steps it has not
// done yet. A step stays open until the role closes it as done or dropped.
import type { Database } from "bun:sqlite";
import { and, asc, eq, isNull } from "drizzle-orm";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { UnknownTeamError } from "./project.ts";
import { getTeam, type TeamRole } from "./team.ts";
import { requireRecipient } from "./inbox.ts";
import { openRoleRuns } from "./role-run.ts";

/** The longest step body: one line a reader takes in at a glance. */
const ROLE_STEP_MAX_CHARS = 300;
/** The runs a step is sent to at most: a step two runs got and did not do waits for a reader, not a third send. */
export const ROLE_STEP_MAX_SENDS = 2;
const ROLE_STEP_CLOSE_REASONS = ["done", "dropped"] as const;
export type RoleStepCloseReason = (typeof ROLE_STEP_CLOSE_REASONS)[number];

export interface RoleStep {
  id: number;
  team: string;
  role: string;
  body: string;
  ticket_ref: string | null;
  written_by_run: number | null;
  created_at: string;
  /** The run ids the tick sent the step to, oldest first. */
  sent_runs: number[];
  closed_at: string | null;
  close_reason: string | null;
  close_note: string | null;
}

type StepRow = Omit<RoleStep, "sent_runs"> & { sent_runs: string };

/** The run ids in a stored `sent_runs` value; anything that is not a JSON list of numbers reads as none. Pure. */
function parseSentRuns(raw: string | null | undefined): number[] {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number" && Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

function fromRow(row: StepRow): RoleStep {
  return { ...row, sent_runs: parseSentRuns(row.sent_runs) };
}

/** The step body, trimmed; refuse an empty one, one with a line break, or one over the cap. Pure. */
export function checkStepBody(raw: string): string {
  const body = raw.trim();
  if (!body) throw new UsageError("the step is empty");
  if (/[\r\n]/.test(body)) throw new UsageError("a step is one line; store each step on its own");
  if (body.length > ROLE_STEP_MAX_CHARS) {
    throw new UsageError(`the step is ${body.length} characters; the limit is ${ROLE_STEP_MAX_CHARS}, so nothing was stored (shorten it)`);
  }
  return body;
}

/** A close reason from a request, refused by name when it is not one. Pure. */
export function parseCloseReason(raw: string | undefined | null): RoleStepCloseReason {
  if (raw && (ROLE_STEP_CLOSE_REASONS as readonly string[]).includes(raw)) return raw as RoleStepCloseReason;
  throw new UsageError(`a step closes as ${ROLE_STEP_CLOSE_REASONS.join(" or ")}${raw ? ` (got '${raw}')` : ""}`);
}

/** A step id from an argument: a positive whole number. Pure. */
export function parseStepId(raw: string | number | undefined | null): number {
  const id = typeof raw === "number" ? raw : /^\d+$/.test(raw ?? "") ? Number(raw) : NaN;
  if (!Number.isSafeInteger(id) || id < 1) throw new UsageError(`<id> must be a step id (a positive number)${raw === undefined || raw === null ? "" : `, got '${raw}'`}`);
  return id;
}

/** One step as a line (the brief and `ob role next`): id, body, ticket, and the runs it was sent to. Pure. */
export function stepLine(step: RoleStep): string {
  const ticket = step.ticket_ref ? ` [${step.ticket_ref}]` : "";
  const sent = step.sent_runs.length === 0 ? "" : ` (sent to runs ${step.sent_runs.join(", ")}${step.sent_runs.length >= 2 ? "; sent twice, not done" : ""})`;
  return `#${step.id} ${step.body}${ticket}${sent}`;
}

async function requireTeam(s: Store, team: string): Promise<void> {
  if (!(await getTeam(s, team))) throw new UnknownTeamError(team);
}

export interface NewRoleStep {
  body: string;
  ticket?: string | null;
}

/** Store a step for (team, role). `written_by_run` is the role's open run, or null when it has none. */
export async function addRoleStep(db: Database | Store, team: string, role: TeamRole, step: NewRoleStep): Promise<RoleStep> {
  const body = checkStepBody(step.body);
  const ticket = step.ticket?.trim() || null;
  const s = asStore(db);
  await requireTeam(s, team);
  // A step for a role the tick cannot send to (a muse with no thread bound) would stop the team's tick every time.
  await requireRecipient(s, team, role);
  const [open] = await openRoleRuns(s, team, role);
  const t = s.t.roleStep;
  const rows = (await s.q
    .insert(t)
    .values({ team, role, body, ticket_ref: ticket, written_by_run: open?.id ?? null, created_at: nowIso(), sent_runs: "[]" })
    .returning()) as StepRow[];
  return fromRow(rows[0]!);
}

/** The team's open steps, one role's when `role` is named, oldest first. */
export async function openRoleSteps(db: Database | Store, team: string, role?: TeamRole): Promise<RoleStep[]> {
  const s = asStore(db);
  await requireTeam(s, team);
  const t = s.t.roleStep;
  const where = and(eq(t.team, team), isNull(t.closed_at), ...(role ? [eq(t.role, role)] : []));
  return ((await s.q.select().from(t).where(where).orderBy(asc(t.id))) as StepRow[]).map(fromRow);
}

/** The step `id` of (team, role) while it is open; refuse a step of another team or role, or one already closed. */
async function openStep(s: Store, team: string, role: TeamRole, id: number): Promise<RoleStep> {
  const t = s.t.roleStep;
  const [row] = (await s.q.select().from(t).where(eq(t.id, id)).limit(1)) as StepRow[];
  if (!row || row.team !== team || row.role !== role) throw new AppError(`${team} ${role} has no step ${id}`);
  if (row.closed_at) throw new AppError(`step ${id} is already closed (${row.close_reason ?? "closed"} at ${row.closed_at})`);
  return fromRow(row);
}

/** Close an open step as done or dropped. A drop needs a note that says why. */
export async function closeRoleStep(
  db: Database | Store,
  team: string,
  role: TeamRole,
  id: number,
  reason: RoleStepCloseReason,
  note?: string | null,
): Promise<RoleStep> {
  const why = note?.trim() || null;
  if (reason === "dropped" && !why) throw new UsageError(`dropping a step needs --note "<why>"`);
  const s = asStore(db);
  await requireTeam(s, team);
  await openStep(s, team, role, id);
  const t = s.t.roleStep;
  const rows = (await s.q
    .update(t)
    .set({ closed_at: nowIso(), close_reason: reason, close_note: why })
    .where(and(eq(t.id, id), isNull(t.closed_at)))
    .returning()) as StepRow[];
  if (!rows[0]) throw new AppError(`step ${id} is already closed`);
  return fromRow(rows[0]);
}

/**
 * Record that the tick sent an open step to run `runId`. A run already on the list adds nothing, and a step already
 * sent to ROLE_STEP_MAX_SENDS runs keeps its list as it is.
 */
export async function markRoleStepSent(db: Database | Store, team: string, role: TeamRole, id: number, runId: number): Promise<RoleStep> {
  const s = asStore(db);
  await requireTeam(s, team);
  const step = await openStep(s, team, role, id);
  if (step.sent_runs.includes(runId) || step.sent_runs.length >= ROLE_STEP_MAX_SENDS) return step;
  const t = s.t.roleStep;
  const rows = (await s.q
    .update(t)
    .set({ sent_runs: JSON.stringify([...step.sent_runs, runId]) })
    .where(eq(t.id, id))
    .returning()) as StepRow[];
  return fromRow(rows[0]!);
}

/** A step's wake is due for a run once its last turn completed this long ago. */
export const ROLE_STEP_WAKE_MS = 15 * 60_000;

/** The client key of a step wake message: one per set of steps and run (or, with no run, per set of send counts). Pure. */
export function stepWakeKey(team: string, role: string, steps: readonly Pick<RoleStep, "id" | "sent_runs">[], runId: number | null): string {
  const sorted = [...steps].sort((a, b) => a.id - b.id);
  const ids = sorted.map((s) => s.id).join(",");
  // With no run, the send counts keep a later wake (after the started run ended) from matching the first message.
  return `role-step:${team}:${role}:${ids}:${runId ?? `none@${sorted.map((s) => s.sent_runs.length).join(",")}`}`;
}

/** The inbox message that sends a role its due steps. Pure. */
export function stepWakeMessage(team: string, role: string, steps: readonly RoleStep[]): string {
  return [
    `Planned next steps for ${team} ${role} are open:`,
    ...steps.map((s) => `- ${stepLine(s)}`),
    "",
    `Do each now, or close it: \`ob role next ${team} ${role} done <id>\` when it is done, \`ob role next ${team} ${role} drop <id> --note "<why>"\` when it no longer applies.`,
  ].join("\n");
}
