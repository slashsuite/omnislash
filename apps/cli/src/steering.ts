import type { Database } from "bun:sqlite";
import { and, count, desc, eq, sql } from "drizzle-orm";
import { decideFlow } from "../../../platform/state-machine/src/release-flow.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { jasperWrite, type WriteCaller } from "./jasper-write.ts";
import { popiaAllows } from "./popia.ts";
import { readScopingCost } from "./scoping-cost.ts";
import { releaseRegister } from "./releases.ts";
import type { StaffDirectory } from "./staff.ts";

export async function latestSteering(s: Store, releaseId: string) {
  const d = s.t.steeringDecision;
  const [last] = await s.q.select().from(d).where(eq(d.release_id, releaseId)).orderBy(desc(d.n)).limit(1);
  return {
    subState: last?.to_state ?? "steering", expectedN: last?.n ?? 0,
    nextReviewOn: last?.next_review_on ?? null, deadline: last?.deadline ?? null,
  };
}

export async function steeringList(db: Database | Store, workspace: "live" | "test" = "live") {
  const s = asStore(db);
  const register = await releaseRegister(s, { workspace, stage: 5, state: "active" });
  const c = s.t.capabilityNeed;
  const rows = [];
  for (const row of register.rows) {
    const rel = { initiative: row.initiative_key, release: "R" + row.seq };
    const [needs] = await s.q.select({ n: count() }).from(c)
      .where(and(eq(c.initiative, rel.initiative), eq(c.release, rel.release)));
    const { allowed, blocking } = await popiaAllows(s, rel, "real");
    const popia = allowed ? "Cleared" : blocking.length === 1 && blocking[0]?.why === "no_checklist"
      ? "No checklist" : blocking.length + " open";
    rows.push({ ...row, ...await latestSteering(s, row.id), needs: needs!.n, popia, valueAMonth: null, cost: (await readScopingCost(s, row.id)).estimate });
  }
  return { rows, total: register.total, showing: `showing ${rows.length} of ${register.total}` };
}

export type SteeringInput = {
  releaseId: string;
  move: "start" | "wait" | "ceo";
  on: string;
  expectedN: number;
  nextReviewOn?: string;
  nextDeadline?: string;
};

export function recordSteering(db: Database | Store, deps: { directory: StaffDirectory }, caller: WriteCaller, input: SteeringInput) {
  const { releaseId, move, expectedN, on } = input;
  return jasperWrite(asStore(db), deps, caller, {
    name: "steering." + move, target: releaseId, texts: {}, decision: move, releaseId,
  }, async (s, stamp) => {
    // Lock the release against concurrent decisions and stage changes, as for package snapshots.
    const r = s.t.initiativeRelease;
    const [active] = await s.q.update(r).set({ stage: sql`${r.stage}` })
      .where(and(eq(r.id, releaseId), eq(r.stage, 5), eq(r.state, "active"))).returning({ id: r.id });
    if (!active) throw new UsageError("Release is not active at Steering");
    const current = await latestSteering(s, releaseId);
    if (current.expectedN !== expectedN) throw new UsageError("The decision changed; reload");
    const decision = decideFlow(current.subState, {
      type: move, actor: { kind: "person", roles: ["steering_recorder"] }, on,
      ...(input.nextReviewOn && { nextReviewOn: input.nextReviewOn }),
      ...(input.nextDeadline && { nextDeadline: input.nextDeadline }),
    }, {
      provider: false, sponsorAssignedByCeo: false, sensitiveDataPassed: false, discoveryBudgetRecorded: false,
      popia: [], processValidated: false, mapValidated: false, namesAndPlacesOnly: false, baseline: {},
      sr1: { used: false }, sr4: { used: false }, sr2Approved: false, questions: [], risks: [], sources: [],
      scope: [], requirements: [], criteria: [], claims: [], purposes: [], steps: [], conditions: [],
      scopeChangedOn: "", evidence: [], costRecorded: false, peopleConfirmed: false, usesProvider: false,
      providerTestsConfirmed: false, dependencies: [],
      ...(current.nextReviewOn && { nextReviewOn: current.nextReviewOn }),
      ...(current.deadline && { deadline: current.deadline }),
    });
    if (!decision.ok) throw new UsageError(decision.message);
    const n = expectedN + 1;
    await s.q.insert(s.t.steeringDecision).values({
      id: releaseId + "/S" + n, release_id: releaseId, n, move, from_state: current.subState, to_state: decision.to,
      decided_on: on, next_review_on: move === "wait" ? input.nextReviewOn : null,
      deadline: move === "ceo" ? input.nextDeadline : null,
      decided_by: stamp.by, person_id: stamp.personId!, decided_at: nowIso(),
    });
  });
}
