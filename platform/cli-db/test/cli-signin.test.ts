import { expect, test } from "bun:test";
import { chmodSync, rmSync, statSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { openStore, asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { freshDb, freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createSigninSession, findSigninSession, digest } from "../../../apps/cli/src/jasper-signin.ts";
import { sessionPath, readSession } from "../../../apps/cli/src/person-command.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { testId } from "../../../apps/cli/test/held-input-story.ts";
import { minuteLimit, startApproval, redeem } from "../../../apps/cli/src/cli-approval.ts";
import { cliSignIn } from "../../../apps/ob-dashboard/cli-sign-in.ts";
import { provideJasperDomain, provideStore } from "../../../apps/ob-dashboard/provided-store.ts";
import { createRequest } from "../../../apps/cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../apps/cli/src/staff-admin.ts";

async function story(s: Store) {
  const domain = "example.test", email = "lead@" + domain;
  const base = "https://" + crypto.randomUUID() + ".test";
  const path = sessionPath(base);
  const token = "admin-token-that-is-long-enough-000";
  await setConfig(s, "jasper_signin_domain", domain);
  provideStore(async () => s);
  provideJasperDomain(async () => domain);
  const personId = await createSigninSession(s, { email, google_sub: "lead", name: "Lead", hd: domain }, "web");
  await createSigninSession(s, { email, google_sub: "jasper-smoke", name: "Smoke", hd: domain }, "smoke");
  const serve = createObApi({ store: async () => s, token: () => ({ token, path: "/unused", message: null, reason: null }) });
  const api = (route: string, body = {}, session = "") => serve(new Request(base + "/api/ob/" + route, {
    method: "POST", headers: { authorization: "Bearer " + token, "x-ob-session": session }, body: JSON.stringify(body),
  }));
  const limit = minuteLimit(30);
  const browser = (body?: string, origin = base, cookie = "web", query = "") => cliSignIn(new Request(base + "/projects/cli-sign-in" + query, {
    method: body ? "POST" : "GET", headers: { origin, cookie: "jasper_session=" + cookie }, body: body ?? null,
  }), limit);
  const run = (...args: string[]) => runCli(freshDbPath(), args, { api: { base, token, transport: async req => {
    const res = await serve(new Request(req.url, { method: req.method, headers: req.headers, body: req.body }));
    const body = await res.text();
    if (req.url.endsWith("/person/start")) {
      const { code, device } = JSON.parse(body);
      expect((await browser(undefined, base, "web", "?code=" + code)).status).toBe(200);
      expect(await redeem(s, device)).toBeNull();
      expect((await browser("code=" + code, "https://other.test")).status).toBe(403);
      expect((await browser("code=" + code, base, "smoke")).status).toBe(403);
      expect(await redeem(s, device)).toBeNull();
      expect((await browser("code=" + code)).status).toBe(200);
      expect((await browser("code=" + code)).status).toBe(400);
    }
    if (req.url.endsWith("/person/poll")) expect(await redeem(s, JSON.parse(req.body!).device)).toBeNull();
    if (req.headers["x-ob-session"]) expect(req.url).not.toContain(req.headers["x-ob-session"]!);
    return { status: res.status, body };
  } } });
  try {
    const old = await startApproval(s, Date.now() - 610000);
    expect((await browser("code=" + old.code)).status).toBe(400);
    expect(await redeem(s, old.device)).toBeNull();
    for (const key of ["jasper_oidc_issuer", "jasper_signin_domain"])
      expect((await api("config", { key, value: "other.test" })).status).toBe(403);
    for (const name of ["jasper-google-client-id", "jasper-google-client-secret", "jasper-session-secret"]) {
      expect((await api("test-users", { label: "probe", secret_ref: name, value: "other" })).status).toBe(403);
      expect((await api("secrets", { name, value: "other" })).status).toBe(403);
    }
    const refused = async (session: string) => {
      for (const action of ["edit-intake", "review-intake", "whoami", "signout"])
        expect((await api("person/" + action, { email }, session)).status).toBe(403);
    };
    await refused("");
    await refused("web");
    expect((await run("project", "edit", "PRJ-1", "patch.json")).err).toContain("ob signin");
    const login = await run("signin");
    expect(login.err).toBe("");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const session = readSession(path);
    expect(login.out).not.toContain(session);
    expect(await findSigninSession(s, session, domain)).toBeNull();
    expect((await run("whoami")).out).toContain(email);
    const failure = await runCli(freshDbPath(), ["whoami"], { api: { base, token, transport: async req => {
      throw new Error("failed sending " + req.headers["x-ob-session"]);
    } } });
    expect(failure.code).not.toBe(0);
    expect(failure.err).not.toContain(session);
    expect((await run("whoami", "--email", email)).code).not.toBe(0);
    chmodSync(path, 0o644);
    expect((await run("whoami")).err).toContain("0600");
    chmodSync(path, 0o600);
    const { key } = await createRequest(s, staffDirectoryFor(s), { personId }, {
      workspace: "live", title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily",
      whoToday: "Packers", success: "Faster", safeExample: "Box",
    });
    const review = JSON.stringify({ initiative: key, release: "R1", workspace: "live", revision: 1,
      action: { type: "send_back", reason: "Clarify volume" } });
    expect((await run("review-intake", review)).err).toContain("Decision role required");
    await s.q.insert(s.t.projectRole).values({ initiative_key: key, role: "sponsor", email, assigned_by: "CEO", assigned_at: new Date().toISOString() });
    expect((await run("review-intake", review.replace("Clarify volume", testId()))).err).toContain("ID number");
    const [refusal] = await s.q.select().from(s.t.event).where(eq(s.t.event.type, "content.refused"));
    expect(refusal?.actor).toBe("person:" + personId);
    expect(JSON.parse(refusal!.payload!).via).toBe("cli");
    expect((await run("review-intake", review)).err).toBe("");
    expect((await run("review-intake", review)).err).toContain("Already signed");
    const events = await s.q.select().from(s.t.event).where(eq(s.t.event.type, "jasper.write"));
    expect(events.every(e => e.actor === "person:" + personId)).toBe(true);
    expect(events.map(e => JSON.parse(e.payload!).via).filter(Boolean)).toEqual(["cli"]);
    expect(events.length).toBe(2);
    const file = freshDbPath() + ".json";
    const edit = (...flags: string[]) => run("project", "edit", key, file, ...flags);
    try {
      await Bun.write(file, JSON.stringify({ timePerItem: "" }));
      expect((await edit()).out).toContain("No change");
      expect((await run("review-intake", review)).err).toContain("Already signed");
      await Bun.write(file, JSON.stringify({ volume: " Weekly ", timePerItem: " Five minutes " }));
      for (const flag of ["--by", "--email"]) expect((await edit(flag, email)).code).not.toBe(0);
      const result = await edit("--json");
      expect(result.err).toBe("");
      expect(JSON.parse(result.out)).toEqual({
        ref: key + "/R1", revision: 2, changed: ["volume", "timePerItem"], reviewReopened: true,
        fields: { title: "Labels", business: "Shipping", problem: "Slow", volume: "Weekly",
          whoToday: "Packers", success: "Faster", safeExample: "Box", timePerItem: "Five minutes" },
      });
      expect((await edit()).out).toContain("revision 2  No change");
      const [row] = await s.q.select().from(s.t.releaseIntake);
      expect(row).toMatchObject({ revision: 2, volume: "Weekly", time_per_item: "Five minutes" });
      const writes = await s.q.select().from(s.t.event).where(eq(s.t.event.type, "jasper.write"));
      const edits = writes.filter(e => JSON.parse(e.payload!).write === "intake.edit");
      expect(edits).toHaveLength(1);
      expect(edits[0]!.actor).toBe("person:" + personId);
      expect(JSON.parse(edits[0]!.payload!)).toMatchObject({ via: "cli", person_id: personId });
      expect((await run("review-intake", review.replace('"revision":1', '"revision":2'))).err).toBe("");
      await Bun.write(file, JSON.stringify({ timePerItem: "" }));
      expect((await run("project", "edit", key + "/R1", file)).out).toContain("revision 3  Changed timePerItem");
      expect((await s.q.select().from(s.t.releaseIntake))[0]?.time_per_item).toBeNull();
    } finally { rmSync(file, { force: true }); }
    expect((await browser("revoke=" + digest(session))).status).toBe(200);
    await refused(session);
    const issue = async () => {
      const a = await startApproval(s);
      await browser("code=" + a.code);
      return (await redeem(s, a.device))!;
    };
    const next = await issue();
    expect((await api("person/signout", {}, next)).status).toBe(200);
    await refused(next);
    const expired = await issue();
    let status = 400;
    for (let i = 0; i < 31 && status === 400; i++) status = (await browser("code=bad")).status;
    expect(status).toBe(429);
    await s.q.update(s.t.signinSession).set({ expires_at: new Date(0).toISOString() });
    await refused(expired);
    for (let i = 1; i < 20; i++) expect((await api("person/start")).status).toBe(200);
    expect((await api("person/start")).status).toBe(429);
  } finally { rmSync(path, { force: true }); }
}

test("SQLite browser approval and Intake", async () => {
  const s = asStore(freshDb());
  try { await story(s); } finally { await s.close(); }
}, 20000);
test("Postgres browser approval and Intake", async () => {
  const lease = await leaseRealPgDb();
  const s = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try { await story(s); } finally { await s.close(); await lease.release(); }
}, spawnBudget(5));
