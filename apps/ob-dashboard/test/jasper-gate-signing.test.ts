import { expect, setSystemTime, spyOn, test } from "bun:test";
import { eq } from "../../cli/src/db/orm.ts";
import { setConfig } from "../../cli/src/config.ts";
import { openStore, sqliteStoreFor, type Store } from "../../cli/src/db/store.ts";
import { scopedGateView } from "../../cli/src/scoped-gate.ts";
import { assignProjectRole, endCompanyRole } from "../../cli/src/staff.ts";
import { freshDb, spawnBudget } from "../../cli/test/helpers.ts";
import { leaseRealPgDb } from "../../cli/test/pg/real-schema.ts";
import { signingFixture, soloFixture } from "../../cli/test/sign-gate-story.ts";
import { ceo, sponsor } from "../../cli/test/staff-story.ts";
import { gateSigning, writeSignature } from "../src/server/jasper/gate-signing.server.ts";
import { scopingFor } from "../src/server/jasper/scoping-facts.ts";

async function fixture() {
  const s = sqliteStoreFor(freshDb());
  await setConfig(s, "jasper_signin_domain", "example.test");
  const gate = await signingFixture(s);
  const { f, deps, request } = gate;
  const session = { person: { personId: f.owner.personId, staff: true }, smoke: false };
  const load = async () => deps.keyring;
  const read = async (loader: () => Promise<typeof deps.keyring | null> = load, who = session) =>
    (await gateSigning(s, who, await scopedGateView(s, f.id), loader))!;
  const pack = { ...request, decision: "sign_pack_v2" as const };
  return { s, gate, f, session, request, load, read, pack };
}

for (const key of ["failed", "missing"] as const) test(key + " key blocks signing and permits refusal", async () => {
  const { s, gate, f, read, session, request } = await fixture();
  const loader = async () => {
    if (key === "failed") throw new Error("private loader detail");
    return null;
  };
  const log = spyOn(console, "error");
  try {
    const page = await read(loader);
    expect(page.key).toBe(key);
    expect(page.plan_signed.canSign).toBeFalse();
    expect(page.canRefuse).toBeTrue();
    const result = await writeSignature(s, session, request, loader);
    expect(result.error).toBe(key === "missing" ? "Signing is off until the signing key is set." :
      "Signing is not available because the signing key could not be read. Ask an administrator to check it.");
    expect(JSON.stringify([page, result, log.mock.calls])).not.toContain("private loader detail");
    expect(await gate.audit()).toHaveLength(0);
    await gate.refuse("Review again");
    const scope = (id?: number) => scopingFor(s, session.person, f.target.initiative, "R1", id);
    expect(await scope(f.pm.personId)).toMatchObject({ view: { returned: { reason: "Review again" } } });
    expect(await scope()).not.toHaveProperty("view.returned");
  } finally { log.mockRestore(); }
});

test("signing hides proof data and rechecks stale Solo authority", async () => {
  const { s, gate, f, read, session, request, load, pack } = await fixture();
  const toggle = await soloFixture(s, f);
  const smoke = { ...session, smoke: true };
  expect((await read(load, smoke)).canRefuse).toBeFalse();
  for (const caller of [smoke, null]) expect((await writeSignature(s, caller, request, load)).error).toBeTruthy();
  expect((await read()).plan_signed.canSign).toBeTrue();
  expect((await writeSignature(s, session, request, load)).error).toBeNull();
  const notice = (await read()).sign_pack_v2;
  expect(notice).toMatchObject({ canSign: true, solo: true });
  expect((await writeSignature(s, session, pack, load)).error).toContain("Reload the gate");
  const confirmed = { ...pack, soloConfirmation: notice.soloConfirmation };
  await toggle(false);
  expect((await read()).sign_pack_v2.canSign).toBeFalse();
  expect((await writeSignature(s, session, confirmed, load)).error).toBeTruthy();
  expect(await gate.stage()).toBe(4);
  await toggle(true);
  expect((await writeSignature(s, session, confirmed, load)).error).toBeNull();
  await toggle(false);
  const page = await read();
  expect(page.solo).toBeTrue();
  expect(page.canRefuse).toBeFalse();
  const [row] = await s.q.select().from(s.t.snapshotSignature);
  for (const value of ["person_id", "personId", "person:", row!.hmac, row!.key_id, ...gate.deps.keyring.keys.values()])
    expect(JSON.stringify(page)).not.toContain(value);
  expect((await read(async () => null)).solo).toBeFalse();
  const e = s.t.event;
  const marked = (await s.q.select().from(e).where(eq(e.type, "jasper.write"))).find(event => JSON.parse(event.payload!).solo)!;
  const payload = JSON.parse(marked.payload!);
  for (const patch of [{ target: payload.target + "0" }, { person_id: f.io.personId }, { write: "snapshot.freeze" }]) {
    await s.q.update(e).set({ payload: JSON.stringify({ ...payload, ...patch }) }).where(eq(e.id, marked.id));
    expect((await read()).solo).toBeFalse();
  }
  await s.q.update(e).set({ actor: "person:" + f.io.personId, payload: marked.payload }).where(eq(e.id, marked.id));
  expect((await read()).solo).toBeFalse();
});

function observeHistory(s: Store) {
  const event = s.q.query.event;
  const findMany = event.findMany.bind(event);
  const reads: (string | null)[][] = [];
  const spy = spyOn(event, "findMany").mockImplementation(options => {
    const query = findMany(options);
    const execute = query.execute.bind(query);
    query.execute = async () => {
      const rows = await execute();
      reads.push(rows.map(row => row.payload));
      return rows;
    };
    return query;
  });
  return { reads, restore: () => spy.mockRestore() };
}

const cutoff = "2031-02-01T00:00:01.000Z";
const before = "2031-02-01T00:00:00.000Z";

async function signSolo(gate: Awaited<ReturnType<typeof signingFixture>>, reverse: boolean, first = before) {
  const owner = () => gate.owner(), officer = () => gate.pack(gate.f.owner);
  try {
    setSystemTime(new Date(first));
    await (reverse ? officer : owner)();
    await gate.readNotice();
    setSystemTime(new Date(cutoff));
    expect((await (reverse ? owner : officer)()).approved).toBeTrue();
  } finally { setSystemTime(); }
}

async function snapshotHistory(s: Store) {
  await setConfig(s, "jasper_signin_domain", "example.test");
  const sandbox = await signingFixture(s);
  const { owner } = sandbox.f;
  const read = async (gate: typeof sandbox, staff = true) => gateSigning(s,
    { person: { personId: owner.personId, staff }, smoke: false },
    await scopedGateView(s, gate.f.id), async () => gate.deps.keyring);
  await soloFixture(s, sandbox.f);
  expect(await read(sandbox)).toMatchObject({ canRefuse: true, plan_signed: { canSign: true } });
  expect(await read(sandbox, false)).toMatchObject({
    canRefuse: false, plan_signed: { canSign: false }, sign_pack_v2: { canSign: false },
  });
  await signSolo(sandbox, false);

  const live = await signingFixture(s, "live", true);
  await assignProjectRole(s, live.deps.directory, sponsor, live.f.target.initiative, "business_owner", owner.email);
  for (const role of ["pm", "io"] as const) await endCompanyRole(s, live.deps.directory, ceo, role, owner.email);
  live.f.owner = owner;
  await soloFixture(s, live.f);
  await signSolo(live, true);

  const e = s.t.event;
  const actor = "person:" + owner.personId;
  const row = (payload: string | null, patch: Partial<typeof e.$inferInsert> = {}) =>
    ({ ts: cutoff, source: "jasper", type: "jasper.write", actor, payload, ...patch });
  const target = (gate: typeof live) => "snapshot:" + gate.request.snapshotId;
  const payload = (target: string, write = "snapshot.sign_pack_v2") =>
    JSON.stringify({ target, write, person_id: owner.personId, solo: true });
  const testPayload = payload(target(sandbox));
  const escapedTarget = testPayload.replace('"target"', String.raw`"extra":"\u0000\ud800","target":"other","tar\u0067et"`);
  const livePayload = payload(target(live), "snapshot.plan_signed");
  const unrelated = (gate: typeof live) => "snapshot:" + gate.f.target.initiative + "/R2/S-1";
  await s.q.delete(e).where(eq(e.type, "jasper.write"));
  await s.q.insert(e).values([
    row(payload(target(live) + "0")), row(payload(unrelated(sandbox))), row(livePayload),
    row(null), row(payload(target(live)), { ts: before }), row('{"target":'), row('{"bad":"\\u0000"}'),
    row(payload(target(sandbox)), { ts: before }), row(payload(unrelated(live))), row(escapedTarget),
    row(payload(target(sandbox) + "0")), row(payload(target(sandbox).toLowerCase())),
    row(payload(target(sandbox)), { source: "other" }), row(payload(target(sandbox)), { type: "other" }),
    row(payload(target(live)), { actor: "person:" + live.f.io.personId }),
    row(payload(target(sandbox) + "\0")),
    ...(s.kind === "sqlite" ? [row(testPayload + "\0junk")] : []),
    row('{"target":' + JSON.stringify(target(sandbox)) + ',"target":' + JSON.stringify(target(live) + "0") + '}'),
    row(JSON.stringify({ nested: { target: target(sandbox) } })),
  ]);
  const observed = observeHistory(s);
  try {
    const pages = [await read(sandbox), await read(live)];
    expect(pages.map(page => page?.solo)).toEqual([true, true]);
    expect(observed.reads).toEqual([[escapedTarget], [livePayload]]);
    await s.q.delete(e).where(eq(e.type, "jasper.write"));
    const invalid = [
      payload(target(sandbox), "snapshot.plan_signed"), // The earlier signature.
      payload(target(live)), // The earlier signature in the reverse order.
      testPayload.replace('"solo":true', '"solo":"true"'),
      testPayload.replace('"solo":true', '"solo":1'),
      testPayload.replace('"person_id":' + owner.personId, '"person_id":"' + owner.personId + '"'),
    ];
    await s.q.insert(e).values(invalid.map(payload => row(payload)));
    expect((await read(sandbox))?.solo).toBeFalse();
    expect((await read(live))?.solo).toBeFalse();
  } finally { observed.restore(); }
}

test("Solo history returns only the verified snapshot payloads on SQLite", async () => {
  const s = sqliteStoreFor(freshDb());
  try { await snapshotHistory(s); }
  finally { await s.close(); }
});

test("Solo history returns only the verified snapshot payloads on PostgreSQL", async () => {
  const lease = await leaseRealPgDb();
  const s = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try { await snapshotHistory(s); }
  finally { await s.close(); }
}, spawnBudget(3));

test("Solo history accepts either write at equal signing times and skips different signers", async () => {
  const { s, gate, f, read } = await fixture();
  try {
    await soloFixture(s, f);
    await signSolo(gate, false, cutoff);
    const e = s.t.event;
    const marked = (await s.q.select().from(e).where(eq(e.type, "jasper.write")))
      .find(event => JSON.parse(event.payload!).solo)!;
    expect((await read()).solo).toBeTrue();
    await s.q.update(e).set({ payload: marked.payload!.replace("snapshot.sign_pack_v2", "snapshot.plan_signed") })
      .where(eq(e.id, marked.id));
    expect((await read()).solo).toBeTrue();

    const other = await signingFixture(s, "live", true);
    await other.owner();
    await other.pack();
    const observed = observeHistory(s);
    try {
      const page = await gateSigning(s, { person: { personId: other.f.owner.personId, staff: true }, smoke: false },
        await scopedGateView(s, other.f.id), async () => other.deps.keyring);
      expect(page).toMatchObject({ solo: false, plan_signed: { state: "signed" }, sign_pack_v2: { state: "signed" } });
      expect(observed.reads).toEqual([]);
    } finally { observed.restore(); }
  } finally { await s.close(); }
});
