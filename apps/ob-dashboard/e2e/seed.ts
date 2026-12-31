// The back door. Puts the e2e store's model_routes back to SEED_ROUTES, so each test starts from the same
// world. Run as a script by the specs' beforeEach, and called by e2e/serve.ts at start. It also puts the home page's world back
// (seedHome); `bun e2e/seed.ts home empty` leaves the home with nothing to review and no focus.
import { openDb } from "../../cli/src/db.ts";
import { sqliteStoreFor, type Store } from "../../cli/src/db/store.ts";
import { setConfig } from "../../cli/src/config.ts";
import { MODEL_ROUTES_KEY } from "../../cli/src/model-routes.ts";
import { saveFavorites } from "../../cli/src/t3-favorites.ts";
import { configIo } from "../../../platform/dashboard-kit/src/server/config-io.ts";
import { and, eq, inArray } from "../../cli/src/db/orm.ts";
import { DECISION_SOURCE, DECISION_TYPE, recordDecision } from "../../cli/src/decisions.ts";
import { addLink, addTags, createItem, deleteItem, queryItems, editItem, getItem, setDecidedAt } from "../../cli/src/items.ts";
import { registerProject } from "../../cli/src/project.ts";
import { addTeam } from "../../cli/src/team.ts";
import { assignRef } from "../../cli/src/refs.ts";
import { createScheduledJob } from "../../cli/src/scheduled-jobs.ts";
import { registerAgent } from "../../../platform/cli-coord/src/agent.ts";
import {
  BUSY_MOVES,
  DB_PATH,
  FOCUS_TITLES,
  MACHINE_PLANNING,
  MACHINE_PROJECT,
  MACHINE_ROWS,
  GROUP_TEAM,
  QUEUE_PROJECT,
  QUEUE_SEED,
  REVIEW_NOTE,
  REVIEW_REF,
  REVIEW_TITLE,
  SCHEDULE_AT,
  SCHEDULE_FAILED_TAIL,
  SCHEDULES,
  SEED_FAVOURITES,
  SEED_FAVOURITES_AT,
  SEED_ROUTES,
  SIBLING_OPENED,
  SIBLING_PROJECT,
  SIBLING_TITLE,
  TIMELINE_PR,
  TIMELINE_PROJECT,
  TIMELINE_TITLES,
} from "./world.ts";

export type HomeSeed = "full" | "empty";

/** The item titled `title`, created on the first seed and found by its title after that. */
async function itemTitled(store: Store, title: string): Promise<string> {
  const [row] = (await store.q.select({ id: store.t.item.id }).from(store.t.item).where(eq(store.t.item.title, title)).limit(1)) as { id: string }[];
  return row?.id ?? (await createItem(store, { type: "task", title, priority: 2 }));
}

/** Back to open, unblocked and unranked: whatever a test did to the item through the drawer is undone. */
async function resetItem(store: Store, id: string, todayRank: number | null): Promise<void> {
  await store.q
    .update(store.t.item)
    .set({ status: "open", block_reason: null, block_owner: null, closed_at: null, today_rank: todayRank })
    .where(eq(store.t.item.id, id));
}

export async function seedHome(store: Store, state: HomeSeed): Promise<void> {
  const review = await itemTitled(store, REVIEW_TITLE);
  const [ref] = (await store.q.select({ ref: store.t.item.ref }).from(store.t.item).where(eq(store.t.item.id, review))) as { ref: string | null }[];
  // createItem gives it an OB ref; the builder's ticket is an OS ref, so it gets one (the first on this store).
  if (ref?.ref !== REVIEW_REF) {
    const got = await assignRef(store, review, "OS");
    if (got !== REVIEW_REF) throw new Error(`seed: the review item got ${got}, not ${REVIEW_REF}`);
  }
  await resetItem(store, review, null);
  for (const [i, title] of FOCUS_TITLES.entries()) await resetItem(store, await itemTitled(store, title), state === "full" ? i + 1 : null);
  await registerAgent(store, {
    id: "os-1",
    ticket: REVIEW_REF,
    branch: "os-1",
    status: state === "full" ? "needs-human" : "working",
    note: REVIEW_NOTE,
    ttlS: 365 * 86_400,
  });
}

/** A seed project in its team (a project always belongs to a team); the team is made first when it is not there. */
async function seedProject(store: Store, name: string, team: Parameters<typeof addTeam>[1]): Promise<void> {
  await addTeam(store, { ...team, projects: [] });
  await registerProject(store, { name, kind: "side", team: team.name });
}

/**
 * OS-25: QUEUE_PROJECT's queue back to QUEUE_SEED: each item open, unranked for Today, at its seed priority and
 * queue_rank, and touched at the same fixed time, so the order is the seed's whatever a test moved. Runs after
 * seedHome, which must have the store's first OS ref.
 */
export async function seedQueue(store: Store): Promise<void> {
  await seedProject(store, QUEUE_PROJECT, GROUP_TEAM);
  const rank = new Map<number, number>();
  for (const s of QUEUE_SEED) {
    const [row] = (await store.q.select({ id: store.t.item.id }).from(store.t.item).where(eq(store.t.item.title, s.title)).limit(1)) as { id: string }[];
    const id = row?.id ?? (await createItem(store, { type: "task", title: s.title, projectId: QUEUE_PROJECT, priority: s.priority }));
    if (!row && s.tags.length > 0) await addTags(store, id, [...s.tags]);
    const r = (rank.get(s.priority) ?? 0) + 1;
    rank.set(s.priority, r);
    await resetItem(store, id, null);
    await store.q
      .update(store.t.item)
      .set({ priority: s.priority, queue_rank: r, updated_at: "2026-01-01T00:00:00.000Z" })
      .where(eq(store.t.item.id, id));
  }
}

/** The first transition of a spinoff row has no state to come from (U+2014, as `ob spinoff` writes it). */
const NO_STATE = String.fromCharCode(0x2014);

/**
 * OS-27: TIMELINE_PROJECT's items and trail back to the world world.ts describes. The items keep their ids across
 * reseeds; their dates and status are set again, and their trail is deleted and written again at fixed times.
 */
export async function seedTimeline(store: Store): Promise<void> {
  await seedProject(store, TIMELINE_PROJECT, GROUP_TEAM);
  const t = store.t;
  const ids: Record<keyof typeof TIMELINE_TITLES, string> = { closedFromBlocked: "", built: "", decision: "", busy: "" };
  for (const [key, title] of Object.entries(TIMELINE_TITLES) as [keyof typeof TIMELINE_TITLES, string][]) {
    const [row] = (await store.q.select({ id: t.item.id }).from(t.item).where(eq(t.item.title, title)).limit(1)) as { id: string }[];
    const type = key === "decision" ? "decision" : "task";
    ids[key] = row?.id ?? (await createItem(store, { type, title, projectId: TIMELINE_PROJECT, priority: 2 }));
  }
  const items: [string, { status: string; created_at: string; closed_at: string | null }][] = [
    [ids.closedFromBlocked, { status: "done", created_at: "2026-11-09T09:00:00.000Z", closed_at: "2026-11-12T09:00:00.000Z" }],
    [ids.built, { status: "open", created_at: "2026-11-09T10:00:00.000Z", closed_at: null }],
    [ids.decision, { status: "accepted", created_at: "2026-11-10T00:00:00.000Z", closed_at: "2026-11-10T01:00:00.000Z" }],
    [ids.busy, { status: "open", created_at: "2026-11-09T00:00:00.000Z", closed_at: null }],
  ];
  for (const [id, set] of items) {
    await store.q
      .update(t.item)
      .set({ ...set, block_reason: null, block_owner: null, today_rank: null, updated_at: set.closed_at ?? set.created_at })
      .where(eq(t.item.id, id));
  }
  // OS-277: the timeline places a decision at its decided_at, which createItem stamps with now; pin it to the
  // seeded filing time, as a real filing would have it, so the world holds at any hour.
  await setDecidedAt(store, ids.decision, items.find(([id]) => id === ids.decision)![1].created_at);

  await store.q.delete(t.event).where(inArray(t.event.item_id, Object.values(ids)));
  const move = (item_id: string, ts: string, payload: Record<string, unknown>) => ({
    ts,
    source: DECISION_SOURCE,
    type: DECISION_TYPE,
    item_id,
    actor: "human",
    payload: JSON.stringify(payload),
  });
  const row = (n: number, steps: [string, string, string][], extra: Record<string, unknown> = {}) =>
    steps.map(([ts, from, to]) => move(ids.built, ts, { from, to, spinoff_row: n, ...(to === "landed" ? extra : {}) }));
  const busy = Array.from({ length: BUSY_MOVES }, (_, i) => {
    const ts = new Date(Date.parse("2026-11-09T00:01:00.000Z") + i * 60_000).toISOString();
    return move(ids.busy, ts, i % 2 === 0 ? { from: "open", to: "in_progress" } : { from: "in_progress", to: "open" });
  });
  await store.q.insert(t.event).values([
    ...busy,
    move(ids.closedFromBlocked, "2026-11-10T09:00:00.000Z", { from: "open", to: "blocked", note: "waits on review" }),
    move(ids.closedFromBlocked, "2026-11-12T09:00:00.000Z", { from: "blocked", to: "done" }),
    move(ids.decision, "2026-11-10T01:00:00.000Z", { from: "proposed", to: "accepted" }),
    ...row(
      9001,
      [
        ["2026-11-11T08:00:00.000Z", NO_STATE, "queued"],
        ["2026-11-11T08:30:00.000Z", "queued", "building"],
        ["2026-11-11T11:00:00.000Z", "building", "handed-off"],
        ["2026-11-11T12:00:00.000Z", "handed-off", "landed"],
      ],
      // Written by hand here; a real land records pr_url from the branch's merged PR (OS-163).
      { pr_url: TIMELINE_PR },
    ),
    ...row(9002, [
      ["2026-11-13T08:00:00.000Z", NO_STATE, "queued"],
      ["2026-11-13T09:00:00.000Z", "queued", "building"],
    ]),
  ]);
}

/** OS-185: the Slash group over the queue's and timeline's projects, and its sibling project's one item. */
export async function seedGroup(store: Store): Promise<void> {
  await seedProject(store, SIBLING_PROJECT, GROUP_TEAM);
  await addTeam(store, { ...GROUP_TEAM, projects: [QUEUE_PROJECT, TIMELINE_PROJECT, SIBLING_PROJECT] });
  const [row] = (await store.q.select({ id: store.t.item.id }).from(store.t.item).where(eq(store.t.item.title, SIBLING_TITLE)).limit(1)) as { id: string }[];
  const id = row?.id ?? (await createItem(store, { type: "task", title: SIBLING_TITLE, projectId: SIBLING_PROJECT, priority: 2 }));
  await resetItem(store, id, null);
  // Ranked 9, so it sits after QUEUE_PROJECT's ranked high items (1 to 3) in the merged high band.
  await store.q
    .update(store.t.item)
    .set({ priority: 2, queue_rank: 9, created_at: SIBLING_OPENED, updated_at: "2025-12-31T00:00:00.000Z" })
    .where(eq(store.t.item.id, id));
}

/**
 * OS-165: MACHINE_PROJECT's tickets open and their spinoff rows back on their seed states (world.ts MACHINE_ROWS),
 * written straight to the table: a real dispatch would need a repo and a launcher.
 */
export async function seedMachine(store: Store): Promise<void> {
  await seedProject(store, MACHINE_PROJECT, { name: MACHINE_PROJECT });
  const t = store.t;
  const rows = Object.values(MACHINE_ROWS);
  await store.q.delete(t.spinoff).where(inArray(t.spinoff.id, rows.map((r) => r.id)));
  for (const r of rows) {
    const [got] = (await store.q.select({ id: t.item.id, ref: t.item.ref }).from(t.item).where(eq(t.item.title, r.title)).limit(1)) as { id: string; ref: string | null }[];
    const id = got?.id ?? (await createItem(store, { type: "task", title: r.title, projectId: MACHINE_PROJECT, priority: 2 }));
    await resetItem(store, id, null);
    // createItem in a side project leaves no ref; a builder's ticket always has one, so it gets the next OS ref.
    const ref = got?.ref ?? (await assignRef(store, id, "OS"));
    await store.q.insert(t.spinoff).values({
      id: r.id,
      ticket_ref: ref,
      item_id: id,
      repo: "omnislash",
      branch: ref.toLowerCase(),
      worktree: "",
      mode: "interactive",
      brief: r.title,
      status: r.status,
      request_at: "2026-11-24T08:00:00.000Z",
    });
  }
  for (const p of Object.values(MACHINE_PLANNING)) {
    const [got] = (await store.q.select({ id: t.item.id }).from(t.item).where(eq(t.item.title, p.title)).limit(1)) as { id: string }[];
    const id = got?.id ?? (await createItem(store, { type: "task", title: p.title, projectId: MACHINE_PROJECT, priority: 2 }));
    await resetItem(store, id, null);
    // OS-260: the body decides backlog or drilling (a `## Drilled` section), so a test's note on it is undone too.
    await store.q.update(t.item).set({ body: p.body }).where(eq(t.item.id, id));
    if (!got && p.tags.length > 0) await addTags(store, id, [...p.tags]);
  }
}

export type SchedulesSeed = "full" | "empty";

/**
 * OS-312: every scheduled job deleted, then (full) world.ts SCHEDULES created again with their runs written
 * straight to the table at fixed times: a real run needs `ob role tick` on a machine.
 */
export async function seedSchedules(store: Store, state: SchedulesSeed): Promise<void> {
  const t = store.t;
  await store.q.delete(t.scheduledJobRun);
  await store.q.delete(t.scheduledJob);
  if (state === "empty") return;
  const at = new Date(SCHEDULE_AT);
  const failing = await createScheduledJob(store, { ...SCHEDULES.failing }, at);
  const healthy = await createScheduledJob(store, { ...SCHEDULES.healthy }, at);
  const run = (job_id: number, started_at: string, status: "failed" | "succeeded", exit_code: number, output_tail: string | null) => ({
    job_id,
    started_at,
    finished_at: started_at,
    status,
    host: "desk",
    exit_code,
    output_tail,
    role_message_id: null,
  });
  await store.q.insert(t.scheduledJobRun).values([
    run(failing.id, "2026-11-24T06:00:00.000Z", "failed", 1, null),
    run(failing.id, "2026-11-24T07:00:00.000Z", "failed", 1, SCHEDULE_FAILED_TAIL),
    run(healthy.id, "2026-11-24T07:30:00.000Z", "succeeded", 0, null),
  ]);
  await store.q.update(t.scheduledJob).set({ last_run_at: "2026-11-24T07:00:00.000Z", last_status: "failed", last_error: "exit 1: write failed: disk full" }).where(eq(t.scheduledJob.id, failing.id));
  await store.q.update(t.scheduledJob).set({ last_run_at: "2026-11-24T07:30:00.000Z", last_status: "succeeded" }).where(eq(t.scheduledJob.id, healthy.id));
}

export async function seed(store: Store): Promise<void> {
  await setConfig(store, MODEL_ROUTES_KEY, JSON.stringify(SEED_ROUTES));
  await saveFavorites(configIo(store), SEED_FAVOURITES, new Date(SEED_FAVOURITES_AT));
  await seedHome(store, "full");
  await seedQueue(store);
  await seedTimeline(store);
  await seedMachine(store);
  await seedGroup(store);
  await seedSchedules(store, "full");
}

async function seedJasper(store: Store) {
  const releases = store.t.initiativeRelease;
  if ((await store.q.select().from(releases).where(eq(releases.id, "PRJ-14/R1"))).length) return;

  const { preparePackage } = await import("../../cli/test/package-snapshot-story.ts");
  const { at, ceo, sponsor } = await import("../../cli/test/staff-story.ts");
  const { createInitiative, moveRelease, openRelease } = await import("../../cli/src/releases.ts");
  const { assignProjectRole } = await import("../../cli/src/staff.ts");
  const { planAdd } = await import("../../cli/src/commands/plan.ts");
  const { freezeSnapshot } = await import("../../cli/src/package-snapshot.ts");
  const live = await preparePackage(store);
  await live.freeze();
  await moveRelease(store, live.releaseId, { fromStage: 3, toStage: 4 });

  const { directory, personId } = live;
  const { key } = await createInitiative(store, { title: "Stock counts", business: "Warehouse", workspace: "test" });
  await assignProjectRole(store, directory, ceo, key, "sponsor", sponsor, at);
  await assignProjectRole(store, directory, sponsor, key, "pm", "manager@example.test", at);
  const { id: releaseId } = await openRelease(store, key, { stage: 3 });
  const plan = { project: "intake", initiative: key, release: "R1" };
  await planAdd(store, { ...plan, kind: "scope", title: "Warehouse" });
  await planAdd(store, { ...plan, kind: "requirement", title: "Count stock", priority: "must" });
  await planAdd(store, { ...plan, kind: "criterion", title: "Counts match", covers: "F1" });
  const doc = await createItem(store, { type: "reference", title: "Stock package" });
  await freezeSnapshot(store, { directory }, { personId }, { releaseId, doc, docVersion: 1 });
  await moveRelease(store, releaseId, { fromStage: 3, toStage: 4 });
}

async function seedPlans(store: Store, workspace: "live" | "test") {
  await seedJasper(store);
  const { ceo, sponsor } = await import("../../cli/test/staff-story.ts");
  const { createInitiative, openRelease } = await import("../../cli/src/releases.ts");
  const { createSigninSession } = await import("../../cli/src/jasper-signin.ts");
  const { appointGrant, assignProjectRole, setCompanyRole } = await import("../../cli/src/staff.ts");
  const directory = { employment: async () => "active" as const };
  const { key } = await createInitiative(store, { title: "Warehouse continuity", business: "Stock control", workspace });
  const signIn = async (role: string) => {
    const token = (role + "-" + key).toLowerCase();
    const email = token + "@example.test";
    await createSigninSession(store, { google_sub: email, email, name: role, hd: "example.test" }, token);
    return { email, token };
  };
  const pm = await signIn("manager");
  const viewer = await signIn("viewer");
  const business = "owner@example.test";
  await setCompanyRole(store, directory, ceo, "pm", pm.email);
  await assignProjectRole(store, directory, ceo, key, "sponsor", sponsor);
  await assignProjectRole(store, directory, sponsor, key, "pm", pm.email);
  await assignProjectRole(store, directory, sponsor, key, "business_owner", business);
  const { id } = await openRelease(store, key, { stage: 3 });
  const owner = "operator@example.test";
  await appointGrant(store, directory, business, { kind: "fallback_owner", releaseId: id, grantee: owner });
  return { id, pm: pm.token, viewer: viewer.token, owner };
}

async function seedOverlap(store: Store, workspace: "live" | "test") {
  const fixture = await seedPlans(store, workspace);

  const { planAdd } = await import("../../cli/src/commands/plan.ts");
  const [initiative, release] = fixture.id.split("/");
  const plan = { initiative: initiative!, release: release!, project: "intake" };
  await planAdd(store, { ...plan, kind: "scope", title: "Stock" });
  const details = { ...plan, owner: "Dispatch team", due: "2027-01-12" };
  await planAdd(store, { ...details, kind: "decision", title: "Use local delivery times" });
  await planAdd(store, { ...details, kind: "signoff", title: "Confirm the delivery window" });
  return fixture;
}

async function seedStaffRules(store: Store, workspace: "live" | "test", expired: boolean) {
  const { id, pm, viewer: io } = await seedPlans(store, workspace);
  const { ceo } = await import("../../cli/test/staff-story.ts");
  const { setCompanyRole } = await import("../../cli/src/staff.ts");
  await setCompanyRole(store, { employment: async () => "active" }, ceo, "io", io + "@example.test");
  const agreed = new Date(Date.now() - (expired ? 95 : 5) * 86400000).toISOString().slice(0, 10);
  await store.q.insert(store.t.staffRecord).values({ release_id: id, rule: "SR-1", revision: 4,
    evidence: JSON.stringify({ applicability: "used", dates: { baselineAgreed: agreed }, approvedOn: agreed,
      firstApproval: agreed, firstUse: agreed, corrected: [], deleted: [],
      policy: { ground: "s11(1)(f)", purpose: "Time dispatch", reason: "Measure delays", readers: "Owners",
        notice: "Briefing", access: "Help desk", correction: "Review", restriction: "Pause",
        copies: [crypto.randomUUID(), crypto.randomUUID()] } }) });
  return { id, pm, io };
}

async function seedPack(store: Store, workspace: "live" | "test") {
  const { id, pm, viewer: io } = await seedPlans(store, workspace);
  const { ceo } = await import("../../cli/test/staff-story.ts");
  const { setCompanyRole } = await import("../../cli/src/staff.ts");
  const { planAdd } = await import("../../cli/src/commands/plan.ts");
  await setCompanyRole(store, { employment: async () => "active" }, ceo, "io", io + "@example.test");
  const plan = { initiative: id.split("/")[0]!, release: "R1", project: "intake" };
  await planAdd(store, { ...plan, kind: "requirement", title: "Notify dispatch", priority: "must" });
  await planAdd(store, { ...plan, kind: "criterion", title: "Notification arrives", covers: "F1" });
  return { id, pm, io };
}

async function seedConditions(store: Store, workspace: "live" | "test") {
  const fixture = await seedOverlap(store, workspace);
  const { linkNotice } = await import("../../cli/test/scoping-plans-story.ts");
  const doc = await createItem(store, { type: "reference", title: "Pilot notice", projectId: "intake" });
  await linkNotice(store, fixture.id, doc, 1);
  return { ...fixture, doc };
}

async function seedCost(store: Store, workspace: "live" | "test") {
  const { id, viewer } = await seedPlans(store, workspace);
  const { ceo } = await import("../../cli/test/staff-story.ts");
  const { setCompanyRole } = await import("../../cli/src/staff.ts");
  const { createSigninSession } = await import("../../cli/src/jasper-signin.ts");
  const architect = "architect-" + viewer;
  const email = architect + "@example.test";
  await createSigninSession(store, { google_sub: email, email, name: "Architect", hd: "example.test" }, architect);
  await setCompanyRole(store, { employment: async () => "active" }, ceo, "architect", email);
  return { id, architect, viewer };
}

async function seedMyWork(store: Store, workspace: "live" | "test") {
  const { id, pm, viewer } = await seedPlans(store, workspace);
  const { ceo } = await import("../../cli/test/staff-story.ts");
  const { createRequest } = await import("../../cli/src/release-intake.ts");
  const { assignProjectRole } = await import("../../cli/src/staff.ts");
  const directory = { employment: async () => "active" as const };
  const requester = await store.q.query.signinPerson.findFirst({ where: (p, { eq }) => eq(p.email, viewer + "@example.test") });
  const { key, releaseId } = await createRequest(store, directory, { personId: requester!.id }, {
    title: "Delivery review", business: "Stock control", workspace, problem: "Delays",
    volume: "Daily", whoToday: "Clerks", success: "Faster", safeExample: "Boxes",
  });
  await assignProjectRole(store, directory, ceo, key, "pm", pm + "@example.test");
  await store.q.insert(store.t.popiaItem).values({ initiative: key, release: "R1", pop_id: "purpose", discovery: 1, decision: "cleared" });
  return { id, intake: releaseId, pm, viewer };
}

async function seedProcess(store: Store, workspace: "live" | "test") {
  await seedJasper(store);
  const { ceo, sponsor } = await import("../../cli/test/staff-story.ts");
  const { createInitiative, openRelease } = await import("../../cli/src/releases.ts");
  const { createSigninSession } = await import("../../cli/src/jasper-signin.ts");
  const { assignProjectRole, setCompanyRole } = await import("../../cli/src/staff.ts");
  const { writeProcess } = await import("../../cli/src/current-process.ts");
  const directory = { employment: async () => "active" as const };
  const create = (title: string) => createInitiative(store, { title, business: "Warehouse", workspace });
  const { key: recorded } = await create("Stock reconciliation");
  const { key: empty } = await create("Delivery checks");
  const pm = "process-" + recorded.toLowerCase();
  const email = pm + "@example.test";
  const personId = await createSigninSession(store, { google_sub: email, email, name: "Morgan Lee", hd: "example.test" }, pm);
  await setCompanyRole(store, directory, ceo, "pm", email);
  for (const key of [recorded, empty]) {
    await assignProjectRole(store, directory, ceo, key, "sponsor", sponsor);
    await assignProjectRole(store, directory, sponsor, key, "pm", email);
    await openRelease(store, key, { stage: 2 });
  }
  await writeProcess(store, directory, { personId }, {
    initiative: recorded, release: "R1", workspace, revision: 0, action: "save",
    evidence: {
      steps: [
        { lane: "Stock clerk", path: "Main", step: "Count stock" },
        { lane: "Supervisor", path: "Recount", step: "Check discrepancies" },
      ],
      exceptions: [{ exception: "Damaged packaging" }], noExceptions: false,
      handoffs: [{ today: "Paper tally", destination: "Stock register" }], noHandoffs: false,
      fields: [{ name: "Product", location: "Shelf", source: "Catalogue", sensitive: false, handling: "Keep" }],
    },
  });
  return { recorded, empty, pm, viewer: "owner@example.test" };
}

async function assignReviewers(store: Store, initiative: string) {
  const { createSigninSession } = await import("../../cli/src/jasper-signin.ts");
  const at = new Date().toISOString();
  for (const role of ["pm", "io", "sponsor"]) {
    const token = "review-" + role + "-" + initiative.toLowerCase();
    const email = token + "@example.test";
    await createSigninSession(store, { google_sub: token, name: role, email, hd: "example.test" }, token);
    if (role !== "sponsor") await store.q.insert(store.t.staffRole).values({ role, email, set_by: "CEO", set_at: at });
    if (role !== "io") await store.q.insert(store.t.projectRole).values({
      initiative_key: initiative, role, email, assigned_by: "CEO", assigned_at: at,
    });
  }
}

async function ensureSigningKey(store: Store) {
  const { setSecret, getSecret, defaultMasterKey } = await import("../../cli/src/secrets.ts");
  const key = defaultMasterKey().get();
  if (!await getSecret(store, "jasper-signing-key", key))
    await setSecret(store, "jasper-signing-key", crypto.randomUUID(), key);
}

async function journeyPeople(store: Store, id: string) {
  await seedJasper(store);
  await ensureSigningKey(store);
  const { ceo } = await import("../../cli/test/staff-story.ts");
  const { createSigninSession } = await import("../../cli/src/jasper-signin.ts");
  const { setCompanyRole } = await import("../../cli/src/staff.ts");
  const directory = { employment: async () => "active" as const };
  const tokens = { Manager: "manager-" + id, Owner: "owner-" + id, Officer: "officer-" + id };
  let ownerId: number | undefined;
  for (const [name, token] of Object.entries(tokens)) {
    const email = token + "@example.test";
    const personId = await createSigninSession(store, { google_sub: email, email, name, hd: "example.test" }, token);
    if (name === "Owner") ownerId = personId;
  }
  for (const role of ["pm", "architect"] as const)
    await setCompanyRole(store, directory, ceo, role, tokens.Manager + "@example.test");
  await setCompanyRole(store, directory, ceo, "io", tokens.Officer + "@example.test");
  return { ...tokens, ownerId };
}

async function journeyRoles(store: Store, id: string, key: string) {
  const { ceo } = await import("../../cli/test/staff-story.ts");
  const { appointGrant, assignProjectRole } = await import("../../cli/src/staff.ts");
  const directory = { employment: async () => "active" as const };
  const owner = "owner-" + id + "@example.test";
  await assignProjectRole(store, directory, ceo, key, "sponsor", owner);
  await assignProjectRole(store, directory, owner, key, "pm", "manager-" + id + "@example.test");
  for (const role of ["business_owner", "process_owner", "data_owner"] as const)
    await assignProjectRole(store, directory, owner, key, role, owner);
  await appointGrant(store, directory, owner, { kind: "fallback_owner", releaseId: key + "/R1", grantee: owner });
}

async function seedTicketViews(store: Store, reset: boolean) {
  await seedQueue(store);
  const id = (n: number) => itemTitled(store, QUEUE_SEED[n]!.title);
  const member = await id(0);
  const parent = await id(1);
  const sibling = await id(2);
  await store.q.delete(store.t.spinoff).where(eq(store.t.spinoff.item_id, member));
  await store.q.delete(store.t.event).where(eq(store.t.event.item_id, member));
  if (reset) {
    const link = store.t.itemLink;
    await store.q.delete(link).where(and(eq(link.toItem, parent), eq(link.relType, "roadmap_member"), inArray(link.fromItem, [member, sibling])));
    for (const key of [member, parent]) await editItem(store, key, { body: "" });
    return null;
  }
  const body = [
    "## Summary", "Keep people signed in when they return to their workspace.", "",
    "## Drilled", "Start with the session.", "### Cookie handling", "- Keep the secure flag", "- Preserve expiry", "",
    "~~~~ts", "## Inside the example", "const key = '" + "x".repeat(120) + "';", "~~~~", "",
    "> ## Quoted heading", "", "#### More cases", "End of the example.", "",
    "## Done when", "- [ ] Reload keeps the session.", "- [x] Sign out clears the cookie.", "",
    "## Compatibility", "Existing sessions continue to work.",
  ].join("\r\n");
  await editItem(store, member, { body });
  await editItem(store, parent, { body: "## Outcome\nPeople can find their work after signing in.\n\n## Done when\n- [ ] All bands are reachable." });
  await addLink(store, member, "roadmap_member", parent);
  await addLink(store, sibling, "roadmap_member", parent);
  const ref = async (key: string) => (await getItem(store, key))!.ref ?? key;
  const [run] = await store.q.insert(store.t.spinoff).values({
    ticket_ref: await ref(member), item_id: member, repo: QUEUE_PROJECT, agent_id: "Alex", branch: "session",
    complexity: 7, tier: "complex", effort: "medium",
    worktree: "", mode: "interactive", brief: "", status: "launched", request_at: "2026-01-01T00:00:00.000Z",
  }).returning({ id: store.t.spinoff.id });
  await recordDecision(store, member, "queued", "building", {
    actor: "Alex", note: "Reproduce the expired session.", spinoffRow: run!.id,
  });
  return { body, member: await ref(member), parent: await ref(parent), sibling: await ref(sibling) };
}

async function seedDayFocus(store: Store, clear: boolean) {
  for (const item of await queryItems(store, { tag: "fixture:day-focus" })) await deleteItem(store, item.id);
  if (clear) return null;
  const date = new Date().toISOString().slice(0, 10);
  async function make(projectId: string, title: string, status: string, tag = "focus:staff") {
    const id = await createItem(store, { type: "task", title, projectId, status, priority: 2 });
    await addTags(store, id, [tag, "fixture:day-focus"]);
    return id;
  }
  await make(QUEUE_PROJECT, `Focus for ${date}: Verify the dispatch handoff`, "open", "day-focus:staff");
  const waiting = await make(QUEUE_PROJECT, "Reconcile the handoff export", "open");
  const sample = await make(QUEUE_PROJECT, "Prepare the audit sample", "in_progress");
  await addLink(store, sample, "blocks", waiting);
  await store.q.update(store.t.item).set({ priority: 4 }).where(eq(store.t.item.id, waiting));
  for (let i = 1; i <= 12; i++) await make(QUEUE_PROJECT, `Check manifest ${i}`, "open");
  for (const project of [SIBLING_PROJECT, MACHINE_PROJECT]) {
    for (const status of ["open", "in_progress", "ready", "done"]) await make(project, `${project} shipment ${status}`, status);
  }
  return { sample: (await getItem(store, sample))!.ref ?? sample };
}

if (import.meta.main) {
  const db = openDb(DB_PATH);
  const store = sqliteStoreFor(db);
  const [what, state] = process.argv.slice(2);
  if (what === "day-focus") console.log(JSON.stringify(await seedDayFocus(store, state === "clear")));
  else if (what === "ticket-views") console.log(JSON.stringify(await seedTicketViews(store, state === "reset")));
  else if (what === "jasper") await seedJasper(store);
  else if (what === "workspace-snapshot") {
    const { ensureTracker } = await import("../../cli/src/scoping-plan.ts");
    const p = store.t.packageSnapshot;
    const [local] = await store.q.select().from(p).where(eq(p.id, "TEST-1/R1/S-1"));
    if (!local) throw new Error("Missing Test package");
    const { recordEventFor } = await import("../../cli/src/events.ts");
    await recordEventFor(store, { ts: local.frozen_at, source: "jasper", type: "release.refused", payload: { release: local.release_id } });
    await recordEventFor(store, { ts: local.frozen_at, source: "jasper", type: "release.refused", payload: { release: "PRJ-14/R1" } });
    const id = "TEST-1/R1/S-2";
    if (!(await store.q.select().from(p).where(eq(p.id, id))).length) {
      await ensureTracker(store, "live");
      const doc = await createItem(store, { type: "reference", projectId: "jasper-live", title: "Foreign document" });
      await store.q.update(store.t.item).set({ ref: "FOREIGN-1" }).where(eq(store.t.item.id, doc));
      await store.q.insert(p).values({ ...local, id, n: 2, doc_item_id: doc });
    }
  }
  else if (what === "workspace-expire") {
    const { createSigninSession, deleteSigninSession } = await import("../../cli/src/jasper-signin.ts");
    await deleteSigninSession(store, "expired-token");
    await createSigninSession(store, {
      google_sub: "expired", email: "expired@example.test", name: "Expired", hd: "example.test",
    }, "expired-token", Date.now() - 86400000);
  }
  else if (what === "workspace-incident") {
    const { incidentBody } = await import("./world.ts");
    const { raiseIncident } = await import("../../cli/src/incident.ts");
    const { createLink } = await import("../../cli/src/jasper-link.ts");
    const email = "colleague@example.test";
    await store.q.insert(store.t.staffRole).values({ role: "io", email, set_by: "CEO", set_at: new Date().toISOString() });
    const { ref } = await raiseIncident(store, { raisedBy: email, source: "staff", details: incidentBody },
      { routing: { io: null, deputyIo: null }, checkDetails: async () => ({ verdict: "pass" }) });
    console.log(await createLink(store, "incident", ref));
  }
  else if (what === "journey-people" && state) console.log(JSON.stringify(await journeyPeople(store, state)));
  else if (what === "journey-roles" && state && process.argv[4]) await journeyRoles(store, state, process.argv[4]);
  else if (what === "cli-start") {
    const { startApproval } = await import("../../cli/src/cli-approval.ts");
    console.log(JSON.stringify(await startApproval(store)));
  } else if (what === "cli-poll" && state) {
    const { redeem } = await import("../../cli/src/cli-approval.ts");
    const { findSigninSession } = await import("../../cli/src/jasper-signin.ts");
    const token = await redeem(store, state);
    console.log(token ? (await findSigninSession(store, token, "example.test", Date.now(), "cli"))?.email : "pending");
  }
  else if (what === "overview-intake") {
    const { createInitiative, openRelease } = await import("../../cli/src/releases.ts");
    const { key } = await createInitiative(store, { title: "Warehouse returns", business: "Operations", workspace: "test" });
    await openRelease(store, key, { stage: 1 });
    console.log(key);
  }
  else if (what === "reviewers" && state) await assignReviewers(store, state);
  else if (what === "my-work" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedMyWork(store, state)));
  else if (what === "process" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedProcess(store, state)));
  else if ((what === "staff-rules" || what === "expired-sample") && (state === "live" || state === "test"))
    console.log(JSON.stringify(await seedStaffRules(store, state, what === "expired-sample")));
  else if (what === "signing" && (state === "live" || state === "test")) {
    await seedJasper(store);
    const { signingFixture, soloFixture } = await import("../../cli/test/sign-gate-story.ts");
    await ensureSigningKey(store);
    const { f } = await signingFixture(store, state, true);
    if (process.argv[4] === "solo") await soloFixture(store, f);
    console.log(JSON.stringify({ id: f.id, owner: f.owner.token, io: f.io.token, pm: f.pm.token }));
  }
  else if (what === "freeze" && (state === "live" || state === "test")) {
    await seedJasper(store);
    const { freezeFixture } = await import("../../cli/test/freeze-release-story.ts");
    const { id, pm, owner, viewer } = await freezeFixture(store, state, true);
    console.log(JSON.stringify({ id, pm: pm.token, owner: owner.token, viewer: viewer.token }));
  }
  else if (what === "evidence" && (state === "live" || state === "test")) {
    const fixture = await seedConditions(store, state);
    const { planAdd } = await import("../../cli/src/commands/plan.ts");
    await planAdd(store, { initiative: fixture.id.split("/")[0]!, release: "R1", project: "intake", kind: "question", title: "Which delivery window?" });
    const person = await store.q.query.signinPerson.findFirst({ where: (p, { eq }) => eq(p.email, fixture.pm + "@example.test") });
    console.log(JSON.stringify({ ...fixture, owner: person!.id }));
  }
  else if (what === "pack" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedPack(store, state)));
  else if (what === "conditions" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedConditions(store, state)));
  else if (what === "overlap" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedOverlap(store, state)));
  else if (what === "cost" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedCost(store, state)));
  else if (what === "plans" && (state === "live" || state === "test")) console.log(JSON.stringify(await seedPlans(store, state)));
  else if (what === "home") {
    if (state !== "full" && state !== "empty") throw new Error(`seed home: full or empty, not ${state}`);
    await seedHome(store, state);
  } else if (what === "schedules") {
    if (state !== "full" && state !== "empty") throw new Error(`seed schedules: full or empty, not ${state}`);
    await seedSchedules(store, state);
  }
  else await seed(store);
  db.close();
}
