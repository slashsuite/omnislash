import { fromCrossJSON, toJSON } from "seroval";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setSecret } from "../../cli/src/secrets.ts";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { eq } from "../../cli/src/db/orm.ts";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createItem } from "../../cli/src/items.ts";
import { recordItem } from "../../cli/src/popia.ts";
import { createSidecar } from "../../cli/src/realtime.ts";
import { settingFor } from "../../cli/src/settings.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { NOT_RECORDED } from "../../cli/src/release-facts.ts";
import { scopedGateView, snapshotChecks } from "../../cli/src/scoped-gate.ts";
import { prepareGate } from "../../cli/test/scoped-gate-story.ts";
import { key } from "../../cli/test/staff-story.ts";
import { provideStore } from "../provided-store.ts";
import { createObHandler } from "../serve-handler.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";

test("built Jasper shows the scoped gate from the frozen snapshot without evidence or reasons", async () => {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  provideStore(async () => store);
  const sidecar = createSidecar({ store });
  let evidence = "";
  const { personId, id, releaseId } = await prepareGate(store, async () => {
    const rel = { initiative: key, release: "R1" };
    const pm = { email: "manager@example.test", roles: ["pm" as const], session: true };
    const rows = await store.q.select().from(store.t.popiaItem).orderBy(store.t.popiaItem.pop_id);
    evidence = await createItem(store, { type: "reference", title: "Evidence" });
    await recordItem(store, rel, rows[0]!.pop_id, { applicable: false, reason: "Marker reason 7Q4" }, pm, rows[0]!.revision);
    await recordItem(store, rel, rows[1]!.pop_id, { applicable: true, evidence: [evidence] }, pm, rows[1]!.revision);
  });
  await store.q.insert(store.t.snapshotItem).values({ snapshot_id: id, source: "record", key: "evidence",
    revision: 1, item_id: null, content: JSON.stringify({ owner: "Private marker QZX", inputs: [] }) });
  await setConfig(store, "jasper_signin_domain", "example.test");
  const dir = mkdtempSync(join(tmpdir(), "gate-test-"));
  const previous = process.env.OMNISLASH_MASTER_KEY_FILE;
  const master = randomBytes(32);
  process.env.OMNISLASH_MASTER_KEY_FILE = join(dir, "key");
  writeFileSync(process.env.OMNISLASH_MASTER_KEY_FILE, master.toString("base64"), { mode: 0o600 });
  const dist = join(import.meta.dir, "../dist");
  const ssr = (await import(join(dist, "server/server.js"))).default;
  const handler = createObHandler({ ssr, sidecar, clientDir: join(dist, "client"), swSource: null,
    jasperAuth: {
      domain: () => settingFor(store, "jasper_signin_domain"),
      async load() { throw new Error("No sign-in in this test"); },
      fetch() { throw new Error("No sign-in in this test"); },
    },
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, ...handler });
  const path = `/projects/releases/${key}/R1/gate`;
  const get = (cookie = "") => fetch(server.url.origin + path, { redirect: "manual", headers: { cookie } });
  try {
    const page = await (await get("jasper_session=owner@example.test")).text();
    for (const value of ["Stage 4 of 7: Scoped gate", "S-9", "Signatures", "Business owner: package", "Information Officer: pack v2",
      "Signing is off until the signing key is set.", "Refuse and return to Scoping"]) expect(page).toContain(value);
    expect(page).toMatch(/data-status="todo"[^>]*>Not recorded<\/span>/);
    expect(page).not.toContain("Private marker QZX");
    expect(page).not.toContain("ownerPersonId");
    expect(page).not.toContain("Marker reason 7Q4");
    // The id is a short number, so look for it in the escaped forms a leaked evidence list takes.
    for (const form of [`[\\"${evidence}\\"]`, `[&quot;${evidence}&quot;]`]) expect(page).not.toContain(form);
    expect(page).not.toMatch(/evidence:|exception_evidence|decided_by|reason:/);
    const viewer = await (await get("jasper_session=manager@example.test")).text();
    expect(viewer).toContain("Only the business owner or the information officer can sign or refuse.");
    expect(viewer).not.toContain("Reason for refusal");
    await setSecret(store, "jasper-signing-key", crypto.randomUUID(), master);
    const ready = await (await get("jasper_session=owner@example.test")).text();
    expect(ready).toContain("This package has open checks.");
    expect(ready).not.toContain("Signing is off");
    const { signinPerson, packageSnapshot } = store.t;
    await store.q.update(signinPerson).set({ name: "Manager" }).where(eq(signinPerson.id, personId));
    for (const [actor, label] of [
      ["person:" + personId, "Manager"], ["person:999999", "Staff member"],
      ["Planning team", "Planning team"], ["manager@example.test", "Staff member"],
    ] as const) {
      await store.q.update(packageSnapshot).set({ frozen_by: actor }).where(eq(packageSnapshot.id, id));
      const html = await (await get("jasper_session=owner@example.test")).text();
      expect(html.replaceAll("<!-- -->", "")).toContain("frozen by " + label);
    }
    expect((await get()).headers.get("location")).toContain("/projects/sign-in");

    const cookie = "jasper_session=owner@example.test";
    const missing = await fetch(new URL(path.replace("/R1/", "/R99/"), server.url), { headers: { cookie } });
    expect(await missing.text()).toContain("This page is not available to you.");
    const assets = join(dist, "server/assets");
    const fn = readdirSync(assets).map(file =>
      /id: "([0-9a-f]+)",\s*name: "refuseScopedGate"/.exec(readFileSync(join(assets, file), "utf8"))?.[1]).find(Boolean);
    expect(fn).toBeTruthy();
    const data = { releaseId, snapshotId: "stale-marker", reason: "Private refusal reason" };
    const { initiativeRelease, event, snapshotItem } = store.t;
    const releases = await store.q.select().from(initiativeRelease);
    const events = await store.q.select().from(event);
    const response = await fetch(new URL("/_serverFn/" + fn, server.url), {
      method: "POST", headers: { cookie, "content-type": "application/json", "x-tsr-serverFn": "true", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(toJSON({ data })),
    });
    expect(response.ok).toBe(true);
    const body = await response.text();
    for (const marker of Object.values(data)) expect(body).not.toContain(marker);
    expect(fromCrossJSON(JSON.parse(body), { refs: new Map() })).toEqual({ result: {
      error: "This package changed. Reload the gate before trying again.",
    } });
    expect(await store.q.select().from(initiativeRelease)).toEqual(releases);
    expect(await store.q.select().from(event)).toEqual(events);

    await store.q.update(snapshotItem).set({ content: "{private-marker" }).where(eq(snapshotItem.key, "evidence"));
    const failed = await (await get(cookie)).text();
    expect(failed).toContain("The gate could not be loaded. Reload the page. If it fails again, ask an administrator.");
    expect(failed).not.toContain("This page is not available to you.");
    expect(failed).not.toContain("private-marker");
  } finally {
    if (previous === undefined) delete process.env.OMNISLASH_MASTER_KEY_FILE;
    else process.env.OMNISLASH_MASTER_KEY_FILE = previous;
    rmSync(dir, { recursive: true });
    sidecar.stop();
    await server.stop(true);
    db.close();
  }
});

test("the scoped gate and the scoping page give a release the same check results", async () => {
  const store = sqliteStoreFor(freshDb());
  await prepareGate(store);
  const scoping = (await loadScoping(store, key, "R1"))!.checks;
  const gate = (await scopedGateView(store, `${key}/R1`)).checks;
  expect(gate.map(c => c.id)).toEqual(scoping.map(c => c.id));
  for (const c of gate) {
    const other = scoping.find(x => x.id === c.id)!;
    const state = other.pass ? "pass" : other.gaps.includes(NOT_RECORDED) ? "not_recorded" : "gaps";
    expect([c.id, c.state]).toEqual([c.id, state]);
    if (c.state === "gaps") expect([c.id, c.gaps]).toEqual([c.id, other.gaps]);
  }
});

test("only snapshots without saved checks infer missing scope, requirements and POPIA", () => {
  const legacy = snapshotChecks([]);
  const saved = legacy.map(({ id }) => ({ source: "check", key: id, content: { pass: true, gaps: [] } }));
  const recorded = snapshotChecks(saved);
  for (const [id, gap] of [["check-2", "No scope items"], ["check-3", "No requirements"],
    ["check-4", "No requirements"], ["check-6", "0 of 14 POPIA items recorded"]]) {
    expect(legacy.find(c => c.id === id)).toMatchObject({ state: "not_recorded", gaps: [gap] });
    expect(recorded.find(c => c.id === id)).toMatchObject({ state: "pass", gaps: [] });
  }
});
