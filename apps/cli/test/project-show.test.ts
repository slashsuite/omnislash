import { measureStory } from "./measure-definition-story.ts";
import { steeringStory } from "./steering-story.ts";
import { expect, test } from "bun:test";
import { setConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { asStore } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest, intakeView } from "../src/release-intake.ts";
import { showRelease } from "../src/release-show.ts";
import { createInitiative, openRelease, setReleaseState } from "../src/releases.ts";
import { scopedGateView } from "../src/scoped-gate.ts";
import { loadScoping } from "../src/scoping-facts.ts";
import { staffDirectoryFor } from "../src/staff-admin.ts";
import { freshDb, freshDbPath, runCli } from "./helpers.ts";
import { prepareGate } from "./scoped-gate-story.ts";

test("Test release CLI matches PM Intake and Scoping checks without changing the database", async () => {
  const path = freshDbPath();
  const db = openDb(path);
  const s = asStore(db);
  const directory = staffDirectoryFor(s);
  await setConfig(s, "jasper_signin_domain", "example.test");
  const pm = "manager@example.test";
  const personId = await createSigninSession(s, { google_sub: "manager", email: pm, name: "Manager", hd: "example.test" }, "manager");
  const { key, releaseId } = await createRequest(s, directory, { personId }, {
    title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily", workspace: "test",
    whoToday: "Packers", success: "Faster", safeExample: "Box",
  });
  const scope = await openRelease(s, key, { stage: 3 });
  const at = new Date().toISOString();
  await s.q.insert(s.t.scopingRecord).values({ release_id: scope.id, kind: "cost", key: "estimate", revision: 1,
    record: JSON.stringify({ estimate: "Private estimate" }), recorded_at: at, recorded_by: pm });
  expect((await showRelease(s, scope.id)).checks.find(c => c.id === "cost")?.reason).toContain("No project PM");
  for (const role of ["pm", "steering_chair", "steering_recorder", "io", "architect"])
    await s.q.insert(s.t.staffRole).values({ role, email: role === "pm" ? pm : role + "@example.test", set_by: "CEO", set_at: at });
  for (const role of ["pm", "process_owner", "data_owner"])
    await s.q.insert(s.t.projectRole).values({ initiative_key: key, role, email: role === "pm" ? pm : role + "@example.test",
      assigned_by: "CEO", assigned_at: at });
  const intake = await intakeView(s, directory, personId, key, "R1");
  if (intake.kind !== "ok") throw new Error(intake.kind);
  const view = (await loadScoping(s, key, "R2", personId))!;
  const before = db.serialize();
  for (const [id, page] of [[releaseId, intake], [scope.id, view]] as const) {
    const cli = await runCli(path, ["project", "show", id, "--json"]);
    expect(cli.err).toBe("");
    expect(cli.out).not.toContain("Private estimate");
    const row = JSON.parse(cli.out);
    expect(row.checks).toEqual(page.checks.map(({ id, label, pass }) => ({ id, label, status: pass ? "pass" : "open" })));
    expect(row.roles).toEqual({
      pm: [pm], requester: id === releaseId ? [pm] : [], sponsor: [], business_owner: [], deputy_io: [],
      process_owner: ["process_owner@example.test"], data_owner: ["data_owner@example.test"],
      steering_chair: ["steering_chair@example.test"], steering_recorder: ["steering_recorder@example.test"],
      io: ["io@example.test"], architect: ["architect@example.test"],
    });
  }
  const text = (await runCli(path, ["project", "show", scope.id])).out;
  expect(text).toContain("Freeze (pm) — no screen or command yet");
  expect(text).toContain("deputy_io  no holder");
  expect(text).toContain("Cost estimate  pass");
  expect(db.serialize().equals(before)).toBe(true);
  await s.q.insert(s.t.intakeDecision).values({ release_id: releaseId, revision: 1, outcome: "send_back",
    reason: "Correct volume", signed_by: "person:" + personId, signed_at: at });
  expect((await showRelease(s, releaseId)).actions).toEqual([{ label: "Correct the request", roles: ["requester"] }]);
  await s.q.update(s.t.staffRole).set({ ended_at: at });
  expect((await showRelease(s, scope.id)).checks.find(c => c.id === "cost")?.status).toBe("pass");
  await setConfig(s, "jasper_signin_domain", "other.test");
  expect((await showRelease(s, scope.id)).checks.find(c => c.id === "cost")).toMatchObject({
    status: "not evaluated", reason: "Directory returned unknown for PM",
  });
  db.close();
});

test("missing PM sign-in leaves only the reader-dependent Scoping checks unevaluated", async () => {
  const s = asStore(freshDb());
  const { key } = await createInitiative(s, { title: "Stock", business: "Shipping", workspace: "test" });
  const { id } = await openRelease(s, key, { stage: 3 });
  await s.q.insert(s.t.projectRole).values({ initiative_key: key, role: "pm", email: "absent@example.test",
    assigned_by: "CEO", assigned_at: new Date().toISOString() });
  const { checks } = await showRelease(s, id);
  expect(checks.filter(c => c.status === "not evaluated").map(c => c.id)).toEqual(["check-9", "check-10", "overlap", "cost"]);
  expect(checks.find(c => c.id === "cost")?.reason).toContain("no sign-in");
  expect(checks.find(c => c.id === "check-2")?.status).toBe("pass");
  await s.close();
});

test("baseline, missing snapshot, staffing and later stages", async () => {
  const s = asStore(freshDb());
  const { key } = await createInitiative(s, { title: "Stock", business: "Shipping" });
  const stage = async (stage: number) => showRelease(s, (await openRelease(s, key, { stage })).id);
  expect((await stage(2)).checks).toContainEqual({ id: "process", label: "Current process", status: "open" });
  expect((await stage(4)).notes).toContain("No frozen snapshot");
  const steering = await stage(5);
  expect(steering.actions.filter(a => !a.availability).map(a => a.label)).toEqual(["Record start", "Record wait", "Refer to CEO"]);
  expect(steering.checks.map(c => c.id)).toEqual(["people", "provider", "dates", "cycle"]);
  expect(steering.checks.every(c => c.status === "not evaluated" && c.reason?.includes("not gathered"))).toBe(true);
  for (const n of [6, 7]) expect((await stage(n)).checks).toEqual([]);
  await s.close();
});

test("Scoped gate reports the frozen checks and outstanding signatures", async () => {
  const s = asStore(freshDb());
  const { releaseId } = await prepareGate(s);
  const gate = await scopedGateView(s, releaseId);
  const row = await showRelease(s, releaseId);
  expect(row.notes).toContain("Frozen snapshot " + gate.snapshot!.id);
  expect(row.checks.map(c => c.id)).toEqual([...gate.checks.map(c => c.id), "signatures"]);
  expect(row.checks.find(c => c.id === "check-7")).toMatchObject({ status: "not evaluated", reason: "Not recorded in Jasper yet" });
  expect(row.checks.at(-1)).toMatchObject({ id: "signatures", status: "open" });
  await s.close();
});

test("recorded Steering decisions change the next actions", async () => {
  const s = asStore(freshDb());
  await steeringStory(s);
  for (const d of await s.q.select().from(s.t.steeringDecision)) {
    const row = await showRelease(s, d.release_id);
    expect(row.actions.some(a => a.label === "Record start")).toBe(false);
    const next = d.move === "start" ? "Confirm staffing" : d.move === "wait" ? "Review due" : "CEO start";
    expect(row.actions.find(a => a.label === next)?.availability).toBe("no screen or command yet");
  }
  await s.close();
});

test("unknown directory leaves measure signatures unverified", async () => {
  const s = asStore(freshDb());
  await setConfig(s, "jasper_signin_domain", "other.test");
  await measureStory(s, async signed => {
    if (signed) expect((await showRelease(s, "PRJ-1/R1")).checks.find(c => c.id === "check-5")?.status).toBe("not evaluated");
  });
  await s.close();
});

test("bare keys select the only non-closed release and list ambiguous choices", async () => {
  const path = freshDbPath();
  const s = asStore(openDb(path));
  const { key } = await createInitiative(s, { title: "Stock", business: "Shipping" });
  const show = () => runCli(path, ["project", "show", key, "--json"]);
  const first = await openRelease(s, key);
  await setReleaseState(s, first.id, { from: "active", to: "closed", reason: "Done" });
  expect((await show()).err).toContain("No non-closed release");
  const second = await openRelease(s, key);
  await setReleaseState(s, second.id, { from: "active", to: "paused", reason: "Wait" });
  expect(JSON.parse((await show()).out)).toMatchObject({ id: second.id, state: "paused" });
  const third = await openRelease(s, key);
  const many = await show();
  expect(many.code).not.toBe(0);
  expect(many.err).toContain(second.id + ", " + third.id);
  expect(many.err).not.toContain(first.id);
  await s.close();
});

test("repo commands reserve project keys on add and rename and still edit ordinary repos", async () => {
  const path = freshDbPath();
  const s = asStore(openDb(path));
  await s.q.insert(s.t.team).values({ name: "core", created_at: new Date().toISOString() });
  const repo = (...args: string[]) => runCli(path, ["project", ...args]);
  const add = (name: string) => repo("add", name, "--team", "core", "--kind", "side");
  expect((await add("PRJ-42")).err).toContain("reserved");
  expect((await add("stock")).code).toBe(0);
  expect((await repo("rename", "stock", "Prj 42")).err).toContain("reserved");
  expect((await repo("edit", "stock", "--stage", "beta")).code).toBe(0);
  expect((await repo("edit", "stock", "--kind", "home")).code).toBe(0);
  expect((await s.q.select().from(s.t.project))[0]?.kind).toBe("home");
  await s.close();
});
