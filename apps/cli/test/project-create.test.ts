import { expect, test } from "bun:test";
import { unlink } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { sha256Hex } from "../src/api/scoped-tokens.ts";
import { createObApi } from "../src/api/server.ts";
import { setConfig } from "../src/config.ts";
import { asStore } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { saveRequest } from "../src/release-intake.ts";
import { releaseRegister } from "../src/releases.ts";
import { staffDirectoryFor } from "../src/staff-admin.ts";
import { freshDb, freshDbPath, runCli } from "./helpers.ts";

const fields = {
  title: "Stock review", business: "Warehouse", problem: "Slow counts", whoToday: "Clerks",
  volume: "Daily", success: "Faster counts", safeExample: "Pens", timePerItem: "One minute",
};
const file = { ...fields, workspace: "test" };
const email = "requester@example.test";
const token = "admin-token-that-is-long-enough-000";
const scoped = "scoped-token-that-is-long-enough-000";

async function fixture() {
  const s = asStore(freshDb());
  await setConfig(s, "jasper_signin_domain", "example.test");
  const signIn = (name: string, email: string) => createSigninSession(s, {
    google_sub: name, name, email, hd: "example.test",
  }, name);
  const personId = await signIn("requester", email);
  await signIn("inactive", "former@outside.test");
  await signIn("jasper-smoke", "jasper-smoke@example.test");
  await signIn("first", "shared@example.test");
  await signIn("second", "shared@example.test");
  const serve = createObApi({
    store: async () => s,
    token: () => ({ token, path: "/nowhere", reason: null, message: null }),
    scopedTokens: () => ({ entries: [{ user: "reader", sha256: sha256Hex(scoped), projects: ["alpha"], families: ["items"] }], path: "/nowhere", message: null }),
  });
  const path = freshDbPath() + ".json";
  let status = 0;
  async function run(data: unknown, by = email, bearer = token, json = false) {
    await Bun.write(path, JSON.stringify(data));
    return runCli(freshDbPath(), ["project", "create", path, ...by ? ["--by", by] : [], ...json ? ["--json"] : []], {
      api: { base: "http://api-host.local", token: bearer, transport: async req => {
        const res = await serve(new Request(req.url, { method: req.method, headers: req.headers, body: req.body }));
        status = res.status;
        return { status, body: await res.text() };
      } },
    });
  }
  return { s, personId, run, status: () => status, async close() { await s.close(); await unlink(path); } };
}

test("project create creates editable Intake for the named staff member and distinguishes session edits", async () => {
  const { s, personId, run, close } = await fixture();
  try {
    const result = await run(file);
    expect(result.err).toBe("");
    expect(result.out).toContain("TEST-1  TEST-1/R1  /projects/releases/TEST-1/R1/intake");
    const register = await releaseRegister(s, { workspace: "test" });
    expect(register.rows).toMatchObject([{ id: "TEST-1/R1", stage: 1 }]);
    expect(await s.q.select().from(s.t.initiative)).toMatchObject([{ title: fields.title, business: fields.business, workspace: "test" }]);
    expect(await s.q.select().from(s.t.releaseIntake)).toMatchObject([{
      requested_by: `person:${personId}`, problem: fields.problem, who_today: fields.whoToday, volume: fields.volume,
      success: fields.success, safe_example: fields.safeExample, time_per_item: fields.timePerItem,
    }]);
    expect(await saveRequest(s, staffDirectoryFor(s), { personId }, {
      initiative: "TEST-1", release: "R1", revision: 1, fields: { ...fields, problem: "Late counts" },
    })).toEqual({ revision: 2 });
    const events = await s.q.select().from(s.t.event).where(eq(s.t.event.type, "jasper.write"));
    expect(events.map(e => JSON.parse(e.payload!))).toMatchObject([
      { write: "intake.request", person_id: personId, session: false },
      { write: "intake.edit", person_id: personId, session: true },
    ]);
    expect((await run({ ...file, title: " STOCK REVIEW " })).err).toContain("TEST-1");
    for (const table of [s.t.initiative, s.t.initiativeRelease, s.t.releaseIntake])
      expect(await s.q.select().from(table)).toHaveLength(1);
    const other = await run({ ...file, workspace: "live" }, email, token, true);
    expect(JSON.parse(other.out)).toEqual({ key: "PRJ-1", releaseId: "PRJ-1/R1", workspace: "live", path: "/projects/releases/PRJ-1/R1/intake" });
  } finally { await close(); }
});

for (const [cause, patch, message, by, bearer] of [
  ["missing requester", {}, "--by", ""],
  ["unknown requester", {}, "No sign-in", "unknown@example.test"],
  ["ambiguous requester", {}, "Multiple sign-ins", "shared@example.test"],
  ["inactive requester", {}, "active staff", "former@outside.test"],
  ["smoke account", { workspace: "live" }, "smoke account", "jasper-smoke@example.test"],
  ["missing problem", { problem: undefined }, "problem is required"],
  ["missing workspace", { workspace: undefined }, "workspace"],
  ["wrong workspace", { workspace: "beta" }, "workspace"],
  ["unknown key", { typo: true }, "typo"],
  ["held content", { problem: "1234567890" }, "held"],
  ["refused content", { problem: "4111111111111111" }, "payment card"],
  ["scoped token", {}, "releases", email, scoped],
] as const) {
  test(`project create refuses ${cause} without creating project rows`, async () => {
    const { s, run, status, close } = await fixture();
    try {
      const result = await run({ ...file, ...patch }, by, bearer);
      expect(result.err).toContain(message);
      expect(result.code).not.toBe(0);
      if (bearer === scoped) expect(status()).toBe(403);
      for (const table of [s.t.initiative, s.t.initiativeRelease, s.t.releaseIntake])
        expect(await s.q.select().from(table)).toEqual([]);
    } finally { await close(); }
  });
}

test("release refuses the removed request form and lists the remaining commands", async () => {
  const help = await runCli(freshDbPath(), ["release", "--help"]);
  expect(help.code).toBe(0);
  const removed = await runCli(freshDbPath(), ["release", "request", "request.json", "--by", email]);
  expect(removed.code).toBe(2);
  expect(removed.err).toContain("usage: ob release list");
  for (const name of ["list", "snapshots", "snapshot", "compare"]) expect(help.out).toContain("release " + name);
});
