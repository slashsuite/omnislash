import { and, desc, eq, isNull } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { parseDate } from "./overnight.ts";
import { releaseWorkspace } from "./release-intake.ts";
import type { StaffDirectory } from "./staff.ts";

type Check = Store["t"]["overlapCheck"]["$inferSelect"];
type Match = Store["t"]["overlapMatch"]["$inferSelect"];
type Scope = { initiative: string; release: string };
type Caller = { personId: number };

async function root(s: Store, { initiative, release }: Scope, writing = false) {
  const workspace = await releaseWorkspace(s, initiative, release);
  const { initiative: i, initiativeRelease: r } = s.t;
  const query = s.q.select({ id: r.id, state: r.state }).from(r)
    .innerJoin(i, eq(i.key, r.initiative_key))
    .where(and(eq(r.id, `${initiative}/${release}`), eq(i.key, initiative), isNull(i.smoke_run_id)));
  // Keep a concurrent close from overtaking the save. SQLite serializes writers.
  const [row] = writing && s.kind === "postgres"
    ? await (query as unknown as { for(mode: "share"): Promise<Awaited<typeof query>> }).for("share")
    : await query;
  if (!workspace || !row) throw new UsageError("Unknown or smoke release");
  if (writing && row.state !== "active") throw new UsageError("An active release is required");
  return { id: row.id, workspace } as const;
}

type Root = Awaited<ReturnType<typeof root>>;

// Resolve the parent before any hold can be created, then recheck it in the save transaction.
async function write<P, T>(
  s: Store, directory: StaffDirectory, { personId }: Caller, input: Scope, name: string,
  parent: (db: Store, release: Root) => Promise<P>,
  save: (db: Store, release: Root, by: string, row: P) => Promise<T>,
) {
  input = { ...input };
  if (await smokeSubject(s, personId)) throw new UsageError("Smoke sessions cannot record overlap");
  const release = await root(s, input, true);
  await parent(s, release);
  return jasperWrite(s, { directory }, { personId }, {
    name, owner: "record_overlap", releaseId: release.id, target: release.id, texts: input,
  }, async (tx, stamp) => {
    const current = await root(tx, input, true);
    if (current.id !== release.id) throw new UsageError("Release changed");
    return save(tx, current, stamp.by, await parent(tx, current));
  });
}

export function addOverlapCheck(s: Store, directory: StaffDirectory, caller: Caller,
  input: Scope & { stage: Check["stage"]; reason?: string; checkedOn: string; dueOn: string }) {
  const { stage, reason, checkedOn, dueOn } = input;
  return write(s, directory, caller, input, "overlap.check", async () => undefined, async (tx, release, by) => {
    if (!["intake", "scoping", "change"].includes(stage)) throw new UsageError("Invalid check stage");
    if (stage === "change" && !reason?.trim()) throw new UsageError("Change reason required");
    if (parseDate(dueOn, "due") < parseDate(checkedOn, "checked")) throw new UsageError("Due before check");
    const [row] = await tx.q.insert(tx.t.overlapCheck).values({
      release_id: release.id, stage, reason: reason?.trim() || null, checked_on: checkedOn, due_on: dueOn, recorded_by: by,
    }).returning();
    return row!;
  });
}

export function addOverlapMatch(s: Store, directory: StaffDirectory, caller: Caller,
  input: Scope & { checkId: number; kind: Match["kind"]; target: string; note: string; recordedOn: string }) {
  const { checkId, kind, target, note, recordedOn, initiative } = input;
  return write(s, directory, caller, input, "overlap.match", async (db, release) => {
    const c = db.t.overlapCheck;
    const [check] = await db.q.select().from(c).where(and(eq(c.id, checkId), eq(c.release_id, release.id)));
    if (!check) throw new UsageError("Unknown overlap check");
    return check;
  }, async (tx, release, by, check) => {
    if (!note?.trim()) throw new UsageError("Match note required");
    if (parseDate(recordedOn, "recorded") < check.checked_on) throw new UsageError("Match before check");
    const { capability: c, initiative: i, overlapMatch: m } = tx.t;
    if (kind === "capability") {
      if (!(await tx.q.select().from(c).where(eq(c.key, target))).length) throw new UsageError("Unknown capability");
    } else if (kind === "project") {
      const [project] = await tx.q.select().from(i).where(and(
        eq(i.key, target), eq(i.workspace, release.workspace), isNull(i.smoke_run_id),
      ));
      if (!project || target === initiative) throw new UsageError("Invalid project");
    } else throw new UsageError("Invalid match kind");
    const [row] = await tx.q.insert(m).values({
      check_id: check.id, kind, target, note, recorded_on: recordedOn, recorded_by: by,
    }).onConflictDoNothing().returning();
    if (!row) throw new UsageError("Duplicate match");
    return row;
  });
}

export function decideOverlapMatch(s: Store, directory: StaffDirectory, caller: Caller,
  input: Scope & { matchId: number; decision: NonNullable<Match["decision"]>; decidedOn: string }) {
  const { matchId, decision, decidedOn } = input;
  return write(s, directory, caller, input, "overlap.decide", async (db, release) => {
    const { overlapCheck: c, overlapMatch: m } = db.t;
    const [row] = await db.q.select({ match: m }).from(m).innerJoin(c, eq(c.id, m.check_id))
      .where(and(eq(m.id, matchId), eq(c.release_id, release.id)));
    if (!row) throw new UsageError("Unknown overlap match");
    return row.match;
  }, async (tx, _release, by, match) => {
    if (decision !== "same" && decision !== "different") throw new UsageError("Invalid decision");
    if (parseDate(decidedOn, "decided") < match.recorded_on) throw new UsageError("Decision before match");
    const m = tx.t.overlapMatch;
    const [row] = await tx.q.update(m).set({ decision, decided_by: by, decided_on: decidedOn })
      .where(and(eq(m.id, match.id), eq(m.check_id, match.check_id), isNull(m.decision))).returning();
    if (!row) throw new UsageError("Decision is final");
    return row;
  });
}

export async function listOverlapChecks(s: Store, initiative: string, release: string) {
  const { id } = await root(s, { initiative, release });
  const { overlapCheck: c, overlapMatch: m } = s.t;
  const rows = await s.q.select({ check: c, match: m }).from(c).leftJoin(m, eq(c.id, m.check_id))
    .where(eq(c.release_id, id)).orderBy(desc(c.checked_on), desc(c.id), m.id);
  const history = new Map<number, Check & { matches: Match[] }>();
  for (const { check, match } of rows) {
    const entry = history.get(check.id) ?? { ...check, matches: [] };
    if (match) entry.matches.push(match);
    history.set(check.id, entry);
  }
  return [...history.values()];
}

export async function overlapRecord(s: Store, initiative: string, release: string) {
  const history = await listOverlapChecks(s, initiative, release);
  const latest = history[0] ?? null;
  return {
    latest,
    openMatches: latest?.matches.filter(m => !m.decision) ?? [],
    dueOn: latest?.due_on ?? null,
    overlapOn: history.find(c => c.matches.every(m => m.decision))?.checked_on ?? null,
  };
}
