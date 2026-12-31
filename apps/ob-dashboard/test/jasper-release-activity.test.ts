import { signingFixture, soloFixture } from "../../cli/test/sign-gate-story.ts";
import { freshPgStore } from "../../cli/test/pg/store.ts";
import { expect, spyOn, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { eq } from "../../cli/src/db/orm.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { reviewIntake } from "../../cli/src/intake-review.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { createRequest, saveRequest } from "../../cli/src/release-intake.ts";
import { createInitiative, moveRelease, openRelease } from "../../cli/src/releases.ts";
import { sign, signedFor } from "../../cli/src/snapshot-signature.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { releaseActivity } from "../src/server/jasper/release-activity.server.ts";
import { saveScoping } from "../src/server/jasper/scoping-write.ts";

const ts = "2026-12-20T09:01:00.000Z";
const session = (personId: number) => ({ person: { personId, staff: true }, smoke: false });
async function fixture(s = sqliteStoreFor(freshDb())) {
  await setConfig(s, "jasper_signin_domain", "example.test");
  const story = await preparePackage(s);
  const viewer = session(story.personId);
  const read = async (older?: number) => {
    const page = await releaseActivity(s, viewer, "PRJ-14", "R1", older);
    if (page.kind !== "ok") throw new Error("Missing release");
    return page;
  };
  const event = (target: string, write = "plan.add") => ({
    source: "jasper", type: "jasper.write", ts, actor: story.actor, payload: JSON.stringify({ write, target, reason: "secret" }),
  });
  return { s, ...story, read, viewer, event };
}

test("Intake attributes the sponsor outcome and correction, never the ambiguous creation or reason", async () => {
  const s = sqliteStoreFor(freshDb());
  await setConfig(s, "jasper_signin_domain", "example.test");
  const directory = { employment: async () => "active" as const };
  const login = async (name: string) => ({ personId: await createSigninSession(s, {
    google_sub: name, email: name + "@example.test", name, hd: "example.test",
  }, name) });
  const sponsor = await login("Lead"), requester = await login("Staff");
  const fields = { title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily",
    whoToday: "Packers", success: "Faster", safeExample: "Box" };
  const { key } = await createRequest(s, directory, requester, fields);
  const scope = { initiative: key, release: "R1", workspace: "live", revision: 1 } as const;
  await s.q.insert(s.t.projectRole).values({ initiative_key: key, role: "sponsor", email: "lead@example.test", assigned_by: "CEO", assigned_at: ts });
  await reviewIntake(s, directory, sponsor, { ...scope, action: { type: "send_back", reason: "Private reason" } });
  await saveRequest(s, directory, requester, { ...scope, fields: { ...fields, volume: "Weekly" } });
  expect(await releaseActivity(s, session(requester.personId), key, "R1")).toEqual({ kind: "ok", cursor: null, rows: [
    { ts: expect.any(String), actor: "Staff", label: "Request edited" },
    { ts: expect.any(String), actor: "Lead", label: "Request sent back" },
  ] });
});

test("Scoping adds a release-linked planning item", async () => {
  const { s, read, personId, directory } = await fixture();
  await s.q.delete(s.t.packageSnapshot);
  await saveScoping(s, directory, personId, { initiative: "PRJ-14", release: "R1", workspace: "live",
    kind: "risk", fields: { title: "Delay" } });
  expect((await read()).rows.map(r => r.label)).toEqual(["Planning item added"]);
});

test("freeze and owner signature use their own stamps and suppress unsafe and smoke names", async () => {
  const { s, read, viewer, ownerId, directory, releaseId, freeze, id } = await fixture();
  await freeze();
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  const keyring = { active: "test", keys: new Map([["test", "synthetic key"]]) };
  await sign(s, { directory, keyring }, { personId: ownerId }, { releaseId, workspace: "live", snapshotId: id,
    expectedVersion: (await signedFor(s, releaseId, keyring)).version!, decision: "plan_signed" });
  const p = s.t.signinPerson;
  await s.q.update(p).set({ name: "Zoë D’Souza" }).where(eq(p.id, ownerId));
  expect((await read()).rows.map(r => [r.actor, r.label])).toEqual([
    ["Zoë D’Souza", "Plan signed"], ["Staff member", "Package frozen"],
  ]);
  viewer.smoke = true;
  expect((await read()).rows[0]?.actor).toBe("Staff member");
  viewer.smoke = false;
  await s.q.update(s.t.initiative).set({ smoke_run_id: "fixture" });
  expect((await read()).rows[0]?.actor).toBe("Staff member");
});

test("only exact direct and verified indirect targets survive malformed and adjacent writes", async () => {
  const { s, read, event, f3, releaseId: id } = await fixture();
  const bad = event(id);
  await s.q.insert(s.t.event).values([
    ...["intake:new", "planning:add", "planning:missing", "snapshot:" + id + "/S-99", id + "0",
      id + "0/estimate", "planning:" + id + "0:item", "measure:" + id + "0:1", "intake:" + id + "0"].map(t => event(t)),
    { ...bad, source: "other" }, { ...bad, type: "other" }, { ...bad, payload: "{" }, { ...bad, payload: "{}" },
    event("planning:" + f3, "plan.set"), event(id, "secret"), event(id + "/estimate", "scoping.cost"),
    event("measure:" + id + ":0", "measure.define"), event("baseline:" + id + ":1", "baseline.sign"),
    event("staff-record:" + id + ":SR-1:2", "staff.record"), event("process:" + id, "process.save"),
  ]);
  const result = await read();
  expect(result.rows.map(r => r.label)).toEqual(["Current process saved", "Staff record saved", "Baseline signed",
    "Measure defined", "Cost estimate saved", "Release updated", "Planning item updated"]);
  expect(JSON.stringify(result)).not.toMatch(/secret|@|person:|PRJ-/);
});

test("same-time pages resume after 1000 malformed entries and unrelated writes and after the 25th match", async () => {
  const { s, read, event, releaseId } = await fixture();
  await s.q.insert(s.t.event).values([event(releaseId, "plan.set"), ...Array.from({ length: 25 }, () => event(releaseId))]);
  for (let i = 0; i < 11; i++) await s.q.insert(s.t.event).values(Array.from({ length: 100 }, () => ({
    ...hub(releaseId), payload: JSON.stringify({ release: releaseId, key: "invalid" }), ts: "2026-12-21 09:01:00",
  })));
  await s.q.insert(s.t.event).values(Array.from({ length: 100 }, () => event(releaseId + "0")));
  const sparse = await read();
  expect(sparse.rows).toEqual([]);
  expect(sparse.cursor).toBeGreaterThan(0);
  const full = await read(sparse.cursor!);
  expect(full.rows.map(r => r.label)).toEqual(Array(25).fill("Planning item added"));
  expect(await read(full.cursor!)).toEqual({ kind: "ok", cursor: null, rows: [{ ts, label: "Planning item updated", actor: "Staff member" }] });
});

test("Test and Live are separate and denied or missing releases are unavailable", async () => {
  const { s, viewer, event, read } = await fixture();
  const { key } = await createInitiative(s, { workspace: "test", title: "Test", business: "Office" });
  const { id } = await openRelease(s, key);
  await s.q.insert(s.t.event).values({ ...event(id), ts: "2026-12-20 09:01:00" });
  expect((await read()).rows).toEqual([]);
  expect(await releaseActivity(s, viewer, key, "R1")).toMatchObject({ kind: "ok", rows: [{ ts, label: "Planning item added" }] });
  for (const actor of [null, session(-1), { ...viewer, person: { ...viewer.person, staff: false } }])
    expect(await releaseActivity(s, actor, key, "R1")).toEqual({ kind: "none" });
  expect(await releaseActivity(s, viewer, key, "R2")).toEqual({ kind: "none" });
});

function hub(release: string, seq = 1) {
  return { source: "hub", type: "history.imported", ts,
    payload: JSON.stringify({ release, seq, key: "Q" + seq, action: "updated", fields: ["status", "answer"] }) };
}

for (const engine of ["sqlite", "postgres"]) {
  test(engine + " mixes anonymous hub history with saves and resumes from a same-time import", async () => {
    const lease = engine === "postgres" ? await freshPgStore() : null;
    try {
      const { s, read, event, releaseId, personId } = await fixture(lease?.store);
      const earlier = "2026-12-18T13:50:00.000Z";
      await s.q.update(s.t.signinPerson).set({ name: "Viewer" }).where(eq(s.t.signinPerson.id, personId));
      const actor = "person:" + personId;
      await s.q.insert(s.t.event).values([
        { ...hub(releaseId), actor },
        { ...event(releaseId), actor, ts: earlier },
      ]);
      expect((await read()).rows).toEqual([
        { ts, label: "Q1 updated: status, answer", actor: "Staff member", imported: true },
        { ts: earlier, label: "Planning item added", actor: "Viewer" },
      ]);
      const more = Array.from({ length: 25 }, (_, i) => hub(releaseId, i + 2));
      await s.q.insert(s.t.event).values(more);
      const page = await read();
      expect(page.rows.map(r => r.label)).toEqual(more.map((_, i) => "Q" + (26 - i) + " updated: status, answer"));
      const next = await read(page.cursor!);
      expect(next.rows.map(r => r.label)).toEqual(["Q1 updated: status, answer", "Planning item added"]);
      expect(next.cursor).toBeNull();
    } finally {
      await lease?.release();
    }
  }, 30000);
}

test("hub history requires the exact release, event pair and safe display fields", async () => {
  const { s, read, event, releaseId } = await fixture();
  const row = hub(releaseId);
  const entry = (patch: object) => ({ ...row, payload: JSON.stringify({
    release: releaseId, seq: 1, key: "Q1", action: "updated", fields: [], ...patch,
  }) });
  await s.q.insert(s.t.event).values([
    hub(releaseId + "0"), hub("OTHER/R1"), { ...row, payload: "{" }, entry({ action: "deleted" }),
    entry({ fields: ["bad field"] }), entry({ fields: [null] }), entry({ key: "Q01" }),
    { ...row, payload: event(releaseId).payload }, { ...event(releaseId), payload: row.payload },
    { ...row, type: "jasper.write" }, { ...event(releaseId), type: "history.imported" },
    entry({}), entry({ action: "commented", seq: 2 }),
  ]);
  expect((await read()).rows.map(r => r.label)).toEqual(["Comment on Q1", "Q1 updated"]);
});

for (const order of ["owner", "officer", "independent"]) test("signature history after " + order + " first", async () => {
  const s = sqliteStoreFor(freshDb());
  await setConfig(s, "jasper_signin_domain", "example.test");
  const { f, owner, pack, readNotice } = await signingFixture(s);
  const toggle = order === "independent" ? null : await soloFixture(s, f);
  if (order === "officer") await pack(f.owner);
  else await owner();
  if (toggle) await readNotice();
  if (order === "officer") await owner();
  else await pack(toggle ? f.owner : f.io);
  await toggle?.(false);
  const page = await releaseActivity(s, session(f.pm.personId), f.target.initiative, "R1");
  if (page.kind !== "ok") throw new Error("Missing release");
  expect(page.rows.slice(0, 2).map(row => row.label)).toEqual(order === "independent" ? ["Package signed", "Plan signed"]
    : order === "owner" ? ["Package signed (Solo sign-off)", "Plan signed"] : ["Plan signed (Solo sign-off)", "Package signed"]);
});

for (const engine of ["sqlite", "postgres"]) test(engine + " isolates activity batches and rejects foreign cursors at the store", async () => {
  const lease = engine === "postgres" ? await freshPgStore() : null;
  try {
    const { s, viewer, releaseId, event, f3, read } = await fixture(lease?.store);
    const { key } = await createInitiative(s, { workspace: "test", title: "Test", business: "Office" });
    const { id } = await openRelease(s, key);
    const e = s.t.event;
    const [foreign] = await s.q.insert(e).values(event(releaseId)).returning({ id: e.id });
    // Put a deeply nested import at the cursor boundary in both workspaces.
    const imported = (release: string, seq: number) => {
      const row = hub(release, seq);
      if (seq === 3) row.payload = row.payload.slice(0, -1) + ',"extra":' + "[".repeat(1001) + "0" + "]".repeat(1001) + "}";
      return row;
    };
    await s.q.insert(e).values([
      event("planning:" + f3), event("snapshot:" + id + "/S-99"),
      { ...hub(id), payload: "{" }, { ...hub(id), payload: '{"release":"' + id + '","release":"' + releaseId + '"}' },
      ...Array.from({ length: 27 }, (_, i) => [imported(id, i + 1), imported(releaseId, i + 1)]).flat(),
    ]);
    const observed: number[][] = [];
    const events = s.q.query.event;
    const find = events.findMany.bind(events);
    const spy = spyOn(events, "findMany").mockImplementation(options => {
      const query = find(options);
      const execute = query.execute.bind(query);
      query.execute = async () => {
        const result = await execute();
        observed.push(result.map(row => row.id));
        return result;
      };
      return query;
    });
    try {
      const page = (cursor?: number) => releaseActivity(s, viewer, key, "R1", cursor);
      expect(await page(foreign!.id)).toEqual({ kind: "none" });
      expect(observed).toEqual([[]]);
      const allowed = (await s.q.select().from(e)).filter(r => r.payload?.startsWith('{"release":"' + id + '","seq"')).map(r => r.id).sort((a,b) => b-a);
      const first = await page();
      if (first.kind !== "ok") throw new Error("Missing Test activity");
      expect(first.rows).toHaveLength(25);
      expect(first.rows.every(r => r.actor === "Staff member")).toBe(true);
      expect(first.cursor).toBe(allowed[24]!);
      expect(await page(first.cursor!)).toMatchObject({ cursor: null, rows: [
        { label: "Q2 updated: status, answer" }, { label: "Q1 updated: status, answer" },
      ] });
      expect(observed).toEqual([[], allowed, [allowed[24]!], allowed.slice(25)]);
      expect((await read()).rows[0]?.label).toBe("Q27 updated: status, answer");
    } finally { spy.mockRestore(); }
  } finally { await lease?.release(); }
}, 30000);
