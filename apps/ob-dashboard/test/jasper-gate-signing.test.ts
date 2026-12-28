import { expect, spyOn, test } from "bun:test";
import { eq } from "../../cli/src/db/orm.ts";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { scopedGateView } from "../../cli/src/scoped-gate.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { signingFixture, soloFixture } from "../../cli/test/sign-gate-story.ts";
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
