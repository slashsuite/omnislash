import { planAdd } from "../../../apps/cli/src/commands/plan.ts";
import { appointGrant } from "../../../apps/cli/src/staff.ts";
import { scopingFor } from "../../../apps/ob-dashboard/src/server/jasper/scoping-facts.ts";
import type { ConditionRow } from "../../../apps/cli/src/scoping-conditions.ts";
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { openStore, asStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { freshDb, registerTestProject, freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createSigninSession, findSigninSession, digest } from "../../../apps/cli/src/jasper-signin.ts";
import { sessionPath, readSession } from "../../../apps/cli/src/person-command.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { testId } from "../../../apps/cli/test/held-input-story.ts";
import { approve, minuteLimit, startApproval, redeem } from "../../../apps/cli/src/cli-approval.ts";
import { cliSignIn } from "../../../apps/ob-dashboard/cli-sign-in.ts";
import { provideJasperDomain, provideStore } from "../../../apps/ob-dashboard/provided-store.ts";
import { createRequest } from "../../../apps/cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../apps/cli/src/staff-admin.ts";

async function sessionLifetime(s: Store) {
  const domain = "example.test";
  const start = Date.UTC(2026, 11, 30);
  const issued = start + 3 * 60_000;
  const twelveHours = 12 * 60 * 60_000;
  const expiry = issued + 1_209_600_000;
  const approvalDeadline = start + 10 * 60_000;
  const iso = (time: number) => new Date(time).toISOString();
  const personId = await createSigninSession(s, {
    email: "staff@" + domain, google_sub: "staff", name: "Staff", hd: domain,
  }, "web", issued);
  const sessions = s.t.signinSession;
  await s.q.insert(sessions).values({
    kind: "cli", token_sha256: digest("legacy"), person_id: personId,
    created_at: iso(issued), expires_at: iso(issued + twelveHours),
  });
  const expiring = await startApproval(s, start);
  const unapproved = await startApproval(s, start);
  const approval = await startApproval(s, start);
  expect(await approve(s, personId, approval.code, issued - 1)).toBe(true);
  const token = await redeem(s, approval.device, issued);
  if (!token) throw new Error("Approved device did not receive a session");
  expect(await approve(s, personId, expiring.code, approvalDeadline - 1)).toBe(true);
  expect(await redeem(s, expiring.device, approvalDeadline)).toBeNull();
  expect(await approve(s, personId, unapproved.code, approvalDeadline)).toBe(false);
  const stored = async () => (await s.q.select({ created: sessions.created_at, expires: sessions.expires_at })
    .from(sessions).where(eq(sessions.token_sha256, digest(token))))[0]!;
  const record = await stored();
  expect(record.created).toBe(iso(issued));
  expect((Date.parse(record.expires) - issued) / 1000).toBe(1_209_600);
  const cli = (secret: string, now: number) => findSigninSession(s, secret, domain, now, "cli");
  expect((await cli(token, issued))?.personId).toBe(personId);
  expect((await cli("legacy", issued + twelveHours - 1))?.personId).toBe(personId);
  expect(await cli("legacy", issued + twelveHours)).toBeNull();
  expect((await findSigninSession(s, "web", domain, issued + twelveHours - 1))?.personId).toBe(personId);
  expect(await findSigninSession(s, "web", domain, issued + twelveHours)).toBeNull();
  expect((await cli(token, issued + twelveHours + 1))?.personId).toBe(personId);
  expect((await cli(token, expiry - 1))?.personId).toBe(personId);
  expect(await cli(token, expiry)).toBeNull();
  expect(await stored()).toEqual(record);
}

test("SQLite CLI sessions expire fourteen days after redemption", async () => {
  const s = asStore(freshDb());
  try { await sessionLifetime(s); } finally { await s.close(); }
});

test("Postgres CLI sessions expire fourteen days after redemption", async () => {
  const lease = await leaseRealPgDb();
  const s = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try { await sessionLifetime(s); } finally { await s.close(); await lease.release(); }
}, spawnBudget(5));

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
  let approvalDisclosure = "";
  const run = (...args: string[]) => runCli(freshDbPath(), args, { api: { base, token, transport: async req => {
    const res = await serve(new Request(req.url, { method: req.method, headers: req.headers, body: req.body }));
    const body = await res.text();
    if (req.url.endsWith("/person/start")) {
      const { code, device } = JSON.parse(body);
      const approvalPage = await browser(undefined, base, "web", "?code=" + code);
      expect(approvalPage.status).toBe(200);
      approvalDisclosure = await approvalPage.text();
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
      for (const action of ["scoping", "solo", "process", "intake", "edit-intake", "review-intake", "whoami", "signout"])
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
    const sessions = s.t.signinSession;
    const [issued] = await s.q.select({ created: sessions.created_at, expires: sessions.expires_at })
      .from(sessions).where(eq(sessions.token_sha256, digest(session)));
    const issuedDays = (Date.parse(issued!.expires) - Date.parse(issued!.created)) / 86_400_000;
    expect(approvalDisclosure.includes(`for ${issuedDays} days, including decisions and signatures.`)).toBe(true);
    expect((await (await browser()).text()).includes(`Expires ${issued!.expires}`)).toBe(true);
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
    await intakeCommands(s, base, run, api);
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

test("SQLite browser approval and signed-in commands from Intake to Scoping", async () => {
  const s = asStore(freshDb());
  try { await story(s); } finally { await s.close(); }
}, 20000);
test("Postgres browser approval and signed-in commands from Intake to Scoping", async () => {
  const lease = await leaseRealPgDb();
  const s = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try { await story(s); } finally { await s.close(); await lease.release(); }
}, spawnBudget(5));

async function intakeCommands(s: Store, base: string, run: (...args: string[]) => ReturnType<typeof runCli>,
  api: (route: string, body: object, session: string) => Promise<Response>) {
  const { q, t } = s;
  const root = freshDbPath();
  const home = process.env.HOME;
  const at = new Date().toISOString();
  const domain = "example.test";
  const file = root + "/input.json";
  const login = async (name: string) => {
    const email = name + "@" + domain;
    const token = digest(crypto.randomUUID());
    const personId = await createSigninSession(s, { google_sub: name, email, name, hd: domain }, token);
    await q.update(t.signinSession).set({ kind: "cli" }).where(eq(t.signinSession.token_sha256, digest(token)));
    const dir = root + "/" + name;
    mkdirSync(dir, { recursive: true });
    process.env.HOME = dir;
    writeFileSync(sessionPath(base), token, { mode: 0o600 });
    return { personId, email, dir, token };
  };
  try {
    const pm = await login("manager"), io = await login("officer"), sponsor = await login("sponsor");
    const requester = await login("requester");
    const fields = { workspace: "test", title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily",
      whoToday: "Packers", success: "Faster", safeExample: "Box" } as const;
    const { key, releaseId } = await createRequest(s, staffDirectoryFor(s), requester, fields);
    const other = await createRequest(s, staffDirectoryFor(s), requester, fields);
    for (const [role, actor] of [["pm", pm], ["io", io]] as const)
      await q.insert(t.staffRole).values({ role, email: actor.email, set_by: "CEO", set_at: at });
    for (const [role, actor] of [["pm", pm], ["sponsor", sponsor]] as const)
      await q.insert(t.projectRole).values({ initiative_key: key, role, email: actor.email, assigned_by: "CEO", assigned_at: at });
    const call = (actor: typeof pm, verb: string, ...args: string[]) => {
      process.env.HOME = actor.dir;
      return run("project", verb, key, ...args);
    };
    const writes = async () => (await q.select().from(t.event).where(eq(t.event.type, "jasper.write")))
      .filter(e => JSON.parse(e.payload!).via === "cli" && JSON.parse(e.payload!).target.includes(key + "/"));
    const save = async (actor: typeof pm, verb: string, ...args: string[]) => {
      const before = await writes();
      const result = await call(actor, verb, ...args, "--revision", "1", "--json");
      expect(result.err).toBe("");
      expect(JSON.parse(result.out)).toEqual({ ok: true });
      const added = (await writes()).filter(e => !before.some(b => b.id === e.id));
      expect(added.map(e => e.actor)).toEqual(["person:" + actor.personId]);
    };
    process.env.HOME = root;
    expect((await run("project", "advance", key, "--revision", "1")).err).toContain("Run ob signin first");
    expect((await runCli(freshDbPath(), ["project", "intake", key])).err).toContain("ob signin");
    for (const flag of ["--by", "--email"]) expect((await call(pm, "intake", flag, sponsor.email)).code).not.toBe(0);
    const action = { type: "budget", text: "Two days", revision: 1 };
    for (const body of [{ ref: key, action, workspace: "live" }, { ref: key, action: { ...action, email: pm.email } }])
      expect((await api("person/intake", body, sponsor.token)).status).toBe(400);
    expect((await call(pm, "advance", "--revision", "1")).err).toContain("Decision role required");
    expect((await call(sponsor, "budget", "One day", "--revision", "2")).err).toContain("Stale request revision");
    expect(await writes()).toHaveLength(0);
    expect(await q.select().from(t.intakeBudget).where(eq(t.intakeBudget.release_id, releaseId))).toHaveLength(0);
    {
      const discovery = await createRequest(s, staffDirectoryFor(s), requester, fields);
      await q.insert(t.projectRole).values({ initiative_key: discovery.key, role: "pm", email: pm.email, assigned_by: "CEO", assigned_at: at });
      const ref = discovery.releaseId;
      process.env.HOME = root;
      expect((await run("project", "discovery", ref)).err).toContain("Run ob signin first");
      process.env.HOME = pm.dir;
      const readDiscovery = async () => {
        const result = await run("project", "discovery", ref, "--json");
        expect(result.err).toBe("");
        const { revision, version, expected, history } = JSON.parse(result.out);
        return { controls: { revision, version, expected }, history };
      };
      const initial = await readDiscovery();
      expect(initial).toEqual({ controls: { revision: 1, version: 0, expected: expect.any(String) }, history: [] });
      expect(initial.controls.expected).toBeTruthy();
      const scope = { use: "Mock labels", recipients: "Team", tools: "Offline", additional: "none",
        externalIdentifiers: "none", routine: "documented", basis: "Synthetic administration policy" };
      const no = { scope, answer: "no", reason: "Only sample parcels" };
      const data = { ...initial.controls, decision: no };
      const saveAction = { type: "discovery-save", ...data };
      const submit = async (payload: object, ...args: string[]) => {
        await Bun.write(file, JSON.stringify(payload));
        return run("project", "discovery-save", ref, file, ...args);
      };
      const direct = (action: object, token = pm.token) => api("person/intake", { ref, action }, token);
      const read = { type: "discovery" };
      expect((await direct(read, sponsor.token)).status).toBe(400);
      expect((await direct(saveAction, io.token)).status).toBe(409);
      expect((await direct(read, io.token)).status).toBe(200);
      expect((await direct({ ...read, personId: pm.personId })).status).toBe(400);
      expect((await api("person/intake", { ref, workspace: "live", action: saveAction }, pm.token)).status).toBe(400);
      process.env.HOME = root;
      expect((await submit(data)).err).toContain("Run ob signin first");
      process.env.HOME = pm.dir;
      for (const args of [["extra"], ["--by", io.email], ["--email", io.email], ["--version", "0"], ["--revision", "1"]]) {
        expect((await run("project", "discovery", ref, ...args)).code).not.toBe(0);
        expect((await submit(data, ...args)).code).not.toBe(0);
      }
      for (const patch of [{ type: "intake" }, { personId: io.personId }, { workspace: "live" },
        { revision: 0 }, { revision: 2 }, { version: -1 }, { version: 0.5 }, { version: 2 ** 53 }, { expected: "" },
        { decision: null }, { decision: { ...no, extra: true } }, { decision: { ...no, scope: { ...scope, basis: "" } } },
        { decision: { ...no, scope: { ...scope, routine: "uncovered", basis: undefined } } },
        { decision: { ...no, answer: "unsure", reason: "One? Two?" } }]) {
        const rejected = await submit({ ...data, ...patch });
        expect(rejected.code).not.toBe(0);
        expect(rejected.err).not.toContain(no.reason);
        if (!("type" in patch)) expect((await direct({ ...saveAction, ...patch })).status).toBe(400);
      }
      await Bun.write(file, "{" + no.reason);
      const malformed = await run("project", "discovery-save", ref, file);
      expect(malformed.code).not.toBe(0);
      expect(malformed.err).not.toContain(no.reason);
      const otherView = JSON.parse((await call(pm, "discovery", "--json")).out);
      expect((await submit({ ...data, expected: otherView.expected })).err).toContain("Stale");
      await registerTestProject(s, { name: "samples", kind: "home" });
      await planAdd(s, { initiative: discovery.key, release: "R1", project: "samples", kind: "scope", title: "Parcel lookup" });
      expect((await submit(data)).err).toContain("Stale");
      expect((await direct(saveAction)).status).toBe(400);
      const changed = await readDiscovery();
      expect(changed.controls.expected).not.toBe(data.expected);
      expect(changed.history).toEqual([]);
      const { popiaAllows, collectionBasis } = await import("../../../apps/cli/src/popia.ts");
      const target = { initiative: discovery.key, release: "R1" };
      const checkPermissions = async (discoveryAllowed: boolean) => {
        expect((await popiaAllows(s, target, "discovery")).allowed).toBe(discoveryAllowed);
        expect(await collectionBasis(s, target, false)).toBe(false);
        expect((await popiaAllows(s, target, "real")).allowed).toBe(false);
      };
      const current = { ...data, ...changed.controls };
      expect((await submit(current)).out).toContain(ref + "  discovery-save saved");
      await checkPermissions(true);
      expect((await submit(current)).err).toContain("Stale");
      const question = "Will discovery use any real personal information beyond routine OmniSlash project administration?";
      const human = (await run("project", "discovery", ref)).out;
      for (const text of [question, "No additional personal information for discovery", "current authorization",
        changed.controls.expected, "version 1", "revision 1", scope.basis, no.reason]) expect(human).toContain(text);
      const yes = { answer: "yes", scope: { ...scope, additional: "yes" }, information: "Parcel contacts",
        purpose: "Test delivery", selected: ["POP-2"] };
      for (const decision of [{ ...no, answer: "withdrawn", reason: "Scope under review" },
        { ...no, answer: "unsure", reason: "Are contacts included?" }, yes]) {
        const { controls } = await readDiscovery();
        const result = await submit({ ...controls, decision }, "--json");
        expect(result.err).toBe("");
        expect(JSON.parse(result.out)).toEqual({ ok: true });
        await checkPermissions(false);
      }
      const { controls, history } = await readDiscovery();
      expect(controls.version).toBe(4);
      expect(history.map((row: { answer: string }) => row.answer)).toEqual(["yes", "unsure", "withdrawn", "no"]);
      expect(JSON.parse(history[0].selected_ids)).toEqual(yes.selected);
      expect(JSON.parse(history[0].scope).scope).toEqual(yes.scope);
      const output = (await run("project", "discovery", ref)).out;
      for (const row of history) {
        expect(row.person_id).toBe(pm.personId);
        expect(Date.parse(row.recorded_at)).toBeGreaterThanOrEqual(Date.parse(at));
        for (const text of ["person " + pm.personId, row.recorded_at, row.reason ?? yes.information]) expect(output).toContain(text);
      }
      expect(output).toContain(yes.purpose);
      expect(output).toContain(yes.selected[0]!);
      const overview = await run("project", "show", ref, "--json");
      expect(overview.err).toBe("");
      for (const text of [yes.information, no.reason, scope.basis, controls.expected]) expect(overview.out).not.toContain(text);
      expect(await q.select().from(t.popiaItem).where(eq(t.popiaItem.initiative, discovery.key))).toHaveLength(0);
      expect(await q.select().from(t.intakeDecision).where(eq(t.intakeDecision.release_id, ref))).toHaveLength(0);
      const events = (await q.select().from(t.event).where(eq(t.event.type, "jasper.write")))
        .filter(e => JSON.parse(e.payload!).target === "intake:" + ref);
      expect(events.map(e => e.actor)).toEqual(Array(4).fill("person:" + pm.personId));
    }
    expect((await call(pm, "overlap-check", "--revision", "1")).err).toContain("--checked and --due");
    await save(pm, "overlap-check", "--checked", "2026-12-01", "--due", "2026-12-15");
    const view = JSON.parse((await call(pm, "intake", "--json")).out);
    expect(view.request.revision).toBe(1);
    await Bun.write(file, JSON.stringify({ checkId: view.overlap.id, kind: "project", target: other.key, note: "Shared labels", recordedOn: "2026-12-02" }));
    await save(pm, "overlap-match", file);
    await save(sponsor, "budget", "Two days");
    expect((await run("project", "intake", releaseId)).out).toContain("Shared labels");
    const id = "POP-1";
    await save(pm, "popia-mark", id);
    expect((await call(pm, "popia")).out).toContain(id + "  revision 2");
    await Bun.write(file, JSON.stringify({ applicable: true, keep: [], title: "Log", note: "Labels reviewed", reason: "" }));
    await save(pm, "popia-record", id, file, "--item-revision", "2");
    expect(JSON.parse((await call(io, "popia", "--json")).out).rows[0].revision).toBe(3);
    expect((await call(io, "popia-sign", id, "cleared", "--revision", "1", "--item-revision", "2")).err).toContain("Stale POPIA revision");
    await save(io, "popia-sign", id, "cleared", "--item-revision", "3");
    await save(io, "popia-reopen", id, "Update log", "--item-revision", "4");
    await save(pm, "popia-record", id, file, "--item-revision", "5");
    await save(io, "popia-sign", id, "cleared", "--item-revision", "6");
    await save(sponsor, "advance");
    const before = await writes();
    expect((await call(sponsor, "advance", "--revision", "1")).err).toContain("Use advance --version");
    for (const verb of ["send-back", "reject"])
      expect((await call(sponsor, verb, "Missing details", "--revision", "1")).err).toContain("Active Intake required");
    expect(await writes()).toHaveLength(before.length);
    expect((await q.select().from(t.initiativeRelease).where(eq(t.initiativeRelease.id, releaseId)))[0]?.stage).toBe(2);

    const processOwner = await login("process_owner"), dataOwner = await login("data_owner"), owner = await login("business_owner");
    for (const actor of [processOwner, dataOwner, owner])
      await q.insert(t.projectRole).values({ initiative_key: key, role: actor.email.split("@")[0]!, email: actor.email, assigned_by: "CEO", assigned_at: at });
    const read = async (actor = pm) => {
      const result = await call(actor, "process", "--json");
      expect(result.err).toBe("");
      return JSON.parse(result.out);
    };
    const initial = await read();
    expect(initial.record.revision).toBe(0);
    expect(initial.canEdit).toBe(true);
    await Bun.write(file, JSON.stringify({
      steps: [{ path: "Main", step: "Print", lane: "Packing" }], exceptions: [], noExceptions: true,
      handoffs: [], noHandoffs: true, fields: [{ name: "Label", location: "Desk", source: "Register", sensitive: false, handling: "Retain" }],
    }));
    process.env.HOME = root;
    expect((await run("project", "process-save", key, file, "--revision", "0")).err).toContain("Run ob signin first");
    expect((await call(io, "process-save", file, "--revision", "0")).err).toContain("Write owner required");
    expect((await call(pm, "process-save", file, "--revision", "0")).err).toBe("");
    expect((await call(pm, "process-save", file, "--revision", "0")).err).toContain("Stale revision");
    await save(processOwner, "process-validate", "process");
    await save(dataOwner, "process-validate", "data");
    const baseline = async (actor: typeof pm, verb: string, ...args: string[]) => {
      const { version } = await read(actor);
      expect((await call(actor, verb, ...args, "--version", version)).err).toBe("");
    };
    const validated = await read();
    expect((await call(pm, "sr1", "record", "--version", initial.version)).err).toContain("Stale evidence");
    expect((await call(pm, "sr1", "record")).code).not.toBe(0);
    expect(await read()).toEqual(validated);
    expect(await writes()).toHaveLength(before.length + 3);
    await baseline(pm, "sr1", "record");
    await baseline(io, "sr1", "approve");
    await baseline(pm, "baseline-collect");
    await Bun.write(file, JSON.stringify({ cases: 60, people: 4, median: 6.1, source: "Work register", method: "Timed cases", measuredBy: "PM with team" }));
    await baseline(pm, "baseline-totals", file);
    await baseline(pm, "baseline-sign");
    const architect = await login("architect");
    await q.insert(t.staffRole).values({ role: "architect", email: architect.email, set_by: "CEO", set_at: at });
    const scoping = async (actor = pm) => {
      const response = await call(actor, "scoping", "--json");
      expect(response.err).toBe("");
      return JSON.parse(response.out);
    };
    const day = { success: { op: "<", value: 5 }, failure: { op: ">=", value: 9 } };
    const firstScope = await scoping();
    const ownerScope = await scoping(owner);
    const rows = firstScope.conditions.rows.map((row: ConditionRow) => ({
      ...row, owner: "Manager", evidence: "Log", passRule: "Reviewed", validity: "One month",
    }));
    const measureError = "Check your assignment and reload";
    const stageError = "Editing requires active, unfrozen Scoping";
    const edits = [
      [pm, "measure", "define", { register: "Orders", countRule: "Once", exclusions: [], qualityLimits: ["Unique"],
        sample: "All", savingsFormula: "Hours saved", measures: [{ key: "Time", unit: "min" }] }, measureError, measureError, measureError],
      [owner, "measure", "limits", [{ key: "Time", day30: day, day90: day }], measureError, measureError, measureError],
      [pm, "measure", "sign", null, measureError, measureError, measureError],
      [owner, "measure", "sign", null, measureError, measureError, measureError],
      [pm, "plan", "fallback", { action: "Use paper", level: "Branch", afterStepThree: "Reconcile", owner: requester.email },
        "assigned PM", "This plan changed", stageError],
      [pm, "plan", "incident", { responsibleParty: "Branch", io: "Officer", deputyIo: "Deputy", operator: "Clerk",
        contain: "Disconnect", preserveEvidence: "Keep logs", routeToIo: "Call officer", noticeDecision: "Assess impact" },
        "assigned PM", "This plan changed", stageError],
      [pm, "conditions", "", { rows }, "assigned PM", "This plan changed", stageError],
      [pm, "pm-overlap", "", { confirmed: true, dueOn: at.slice(0, 10) }, "assigned PM", "Scope or review changed", "Could not confirm the save"],
      [architect, "cost", "", { estimate: "Two days" }, "Sign in as an architect", "This estimate changed", stageError],
    ] as const;
    const submit = async (edit: typeof edits[number], actor: typeof pm, versions: Record<string, string>) => {
      const [, verb, kind, data] = edit;
      if (data) await Bun.write(file, JSON.stringify(data));
      return call(actor, verb, ...(kind ? [kind] : []), ...(data ? [file] : []),
        "--version", versions[verb === "plan" ? kind : verb]!, "--json");
    };
    for (const edit of edits)
      expect((await submit(edit, edit[0], firstScope.versions)).err).toContain(edit[6]);
    const change = async (actor: typeof pm, verb: "item" | "pack" | "staff-rule", kind: string, data: object, version: string) => {
      await Bun.write(file, JSON.stringify(data));
      return (await call(actor, verb, kind, file, "--version", version)).err;
    };
    expect(firstScope.versions.item).toBeUndefined();
    expect(await change(pm, "item", "add", { kind: "risk", fields: { title: "Delay" } },
      Buffer.from(JSON.stringify({ id: null })).toString("base64url"))).toContain("unfrozen");
    const rule = { rule: "SR-4" };
    const item = { key: "C-1", text: "Notify applicants", reviewer: "Dispatch lead", fields: ["Address"],
      recipients: ["Dispatch"], lawfulGround: "Consent", staffRule: "not_applicable",
      requirement: { key: "F1", revision: 1 }, criterion: { key: "AC1", revision: 1 } };
    expect(await change(pm, "pack", "record", item, firstScope.versions.pack.new)).toContain(stageError);
    expect(await change(pm, "staff-rule", "unused", rule, firstScope.versions["staff-rule"]["SR-4"])).toContain("unfrozen");
    await baseline(owner, "advance");
    const final = await read();
    expect(final.stage).toBe(3);
    const events = await writes();
    expect((await call(pm, "baseline-sign", "--version", final.version)).err).toContain("Active stage 2 required");
    expect(await read()).toEqual(final);
    expect(await writes()).toHaveLength(events.length);
    await appointGrant(s, staffDirectoryFor(s), owner.email, { kind: "fallback_owner", releaseId, grantee: requester.email });
    await registerTestProject(s, { name: "intake", kind: "home" });
    const plan = { initiative: key, release: "R1", project: "intake" };
    const scope = await planAdd(s, { ...plan, kind: "scope", title: "Notifications" });
    const checks = ["check-5", "check-9", "check-10", "overlap", "cost"];
    let current = await scoping();
    for (const id of checks) expect(current.checks.find((c: { id: string }) => c.id === id).gaps.length).toBeGreaterThan(0);
    for (const edit of edits) {
      const { versions } = edit[0] === owner ? await scoping(owner) : current;
      if (edit[2] === "sign") {
        const stale = edit[0] === owner ? ownerScope : firstScope;
        expect((await submit(edit, edit[0], stale.versions)).err).toContain(measureError);
      }
      expect((await submit(edit, io, versions)).err).toContain(edit[4]);
      expect((await submit(edit, edit[0], versions)).err).toBe("");
      expect((await submit(edit, edit[0], versions)).err).toContain(edit[5]);
      current = await scoping();
    }
    const freshItem = (await scoping()).versions.item.new;
    const requirement = { kind: "requirement", fields: { title: "Send notice", priority: "must" } };
    const add = async (data: object) => {
      await Bun.write(file, JSON.stringify(data));
      const result = await call(pm, "item", "add", file, "--version", freshItem);
      expect(result.err).toBe("");
      return result.out.trim();
    };
    const ownerRead = await scoping(owner);
    expect(ownerRead.records).toBeUndefined();
    expect(ownerRead.versions.item).toBeUndefined();
    expect(await change(owner, "item", "add", requirement, freshItem)).toContain("assigned PM");
    expect(await add(requirement)).toBe("F1");
    expect(await add({ kind: "criterion", fields: { title: "Notice sent", covers: "F1" } })).toBe("AC1");
    expect((await scoping()).records).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "F1", fields: expect.objectContaining(requirement.fields) }),
      expect.objectContaining({ key: "AC1", fields: expect.objectContaining({ covers: "F1" }) }),
    ]));
    expect(ownerScope.versions.pack).toBeUndefined();
    expect(ownerScope.versions["staff-rule"]).toBeUndefined();
    const fresh = current.versions.pack.new;
    expect(await change(io, "pack", "record", item, fresh)).toContain("assigned PM");
    for (const key of ["C-1", "P-1"]) {
      expect(await change(pm, "pack", "record", { ...item, key }, fresh)).toBe("");
      expect(await change(pm, "pack", "record", { ...item, key }, fresh)).toContain("This item changed");
      const version = (await scoping(io)).versions.pack[key];
      expect(await change(pm, "pack", "check", { key }, version)).toContain("routed IO");
      expect(await change(io, "pack", "check", { key }, version)).toBe("");
    }
    const staffVersion = async (actor = pm, name = "SR-4") => (await scoping(actor)).versions["staff-rule"][name];
    const initialRule = await staffVersion();
    expect(await change(io, "staff-rule", "unused", rule, initialRule)).toContain("This rule changed, or you cannot do this step");
    expect(await change(pm, "staff-rule", "unused", rule, initialRule)).toBe("");
    expect(await change(pm, "staff-rule", "unused", rule, initialRule)).toContain("This rule changed");
    const policy = { purpose: "Training", reason: "Review", readers: "Managers", notice: "Email",
      access: "Ask HR", correction: "Tell HR", restriction: "Pause use" };
    expect(await change(pm, "staff-rule", "record", { ...rule, policy }, await staffVersion())).toBe("");
    expect(await change(pm, "staff-rule", "date", { ...rule, applicationEnd: "2099-01-01" }, await staffVersion())).toBe("");
    expect(await change(io, "staff-rule", "approve", rule, await staffVersion(io))).toBe("");
    current = await scoping();
    checks.push("check-7", "check-8");
    const dashboard = await scopingFor(s, pm, key, "R1", pm.personId);
    if (!dashboard.signedIn || !dashboard.view) throw new Error("Missing dashboard Scoping view");
    expect(current).toMatchObject(JSON.parse(JSON.stringify(dashboard.view)));
    for (const id of checks) expect(dashboard.view.checks.find(c => c.id === id)).toMatchObject({ pass: true, gaps: [] });
    expect((await run("project", "scoping", releaseId)).out).toContain("Two days");
    // Age the baseline to exercise confirmation of both expired copies.
    const sr = t.staffRecord;
    const sample = (await q.select().from(sr).where(eq(sr.release_id, releaseId))).find(row => row.rule === "SR-1")!;
    const evidence = JSON.parse(sample.evidence);
    evidence.dates.baselineAgreed = "2020-01-01";
    await q.update(sr).set({ evidence: JSON.stringify(evidence) }).where(and(eq(sr.release_id, releaseId), eq(sr.rule, "SR-1")));
    for (const copy of [1, 2])
      expect(await change(io, "staff-rule", "delete", { rule: "SR-1", copy }, await staffVersion(io, "SR-1"))).toBe("");
    expect((await scoping()).staffRules.sr1.state).toBe("Deletion confirmed");
    const smoke = await login("jasper-smoke");
    expect(await change(smoke, "item", "add", requirement, freshItem)).toContain("Sign in as the assigned PM.");
    const decision = { kind: "decision", fields: { title: "Use email" } };
    expect(await change(owner, "item", "add", decision, freshItem)).toContain("assigned PM");
    expect(await add(decision)).toBe("D1");
    const question = await add({ kind: "question", fields: { title: "Which channel?" } });
    const actionKey = await add({ kind: "action", fields: { title: "Prepare template" } });
    const versions = (await scoping()).versions.item;
    const set = (key: string, data: object) => change(pm, "item", "set", data, versions[key]);
    expect(await set(scope.key, { fields: { title: "Changed" } })).toBe("");
    const renamed = await scoping();
    expect(renamed.scope).toContainEqual(expect.objectContaining({ key: scope.key, title: "Changed" }));
    expect(await change(pm, "item", "set", { fields: { scope_state: "in" } }, renamed.versions.item[scope.key])).toBe("");
    expect(await set(scope.key, { fields: { scope_state: "out" } })).toContain("This record changed");
    expect(await set(question, { resolution: "Email", fields: {} })).toContain("Unexpected");
    expect(await set(question, { resolution: "Email" })).toBe("");
    expect(await set(actionKey, { open: false })).toBe("");
    const closed = await scoping();
    expect(closed.records).toContainEqual({ key: scope.key, kind: "scope", fields: { scope_state: "in" } });
    expect(closed.questions).toContainEqual(expect.objectContaining({ key: question, answer: "Email" }));
    expect(closed.actions).toContainEqual(expect.objectContaining({ key: actionKey, open: false }));
    expect(await change(pm, "item", "set", { open: true }, closed.versions.item[actionKey])).toBe("");
    expect((await scoping()).actions).toContainEqual(expect.objectContaining({ key: actionKey, open: true }));
    const denied = "Sign in as the assigned PM, IO or deputy IO.";
    expect(await change(smoke, "pack", "record", item, fresh)).toContain(denied);
    expect(await change(smoke, "staff-rule", "unused", rule, initialRule)).toContain(denied);
    const outsider = await login("external");
    await q.update(t.signinPerson).set({ email: "external@outside.test" }).where(eq(t.signinPerson.id, outsider.personId));
    expect((await call(outsider, "scoping")).err).toContain("Active staff required");
    await q.insert(t.staffRole).values({ role: "ceo", email: pm.email, set_by: "CEO", set_at: at });
    await q.update(t.projectRole).set({ email: pm.email }).where(eq(t.projectRole.initiative_key, key));
    expect((await call(io, "solo", "on", pm.email, "Coverage")).err).toContain("CEO");
    expect((await call(pm, "solo", "on", pm.email, "Coverage")).out).toContain("Solo mode on");
    expect((await call(pm, "show")).out).toContain("Solo mode is on");
    await Bun.write(file, JSON.stringify({ ...edits[0][3], sample: "All new orders" }));
    expect((await call(pm, "measure", "define", file, "--version", current.versions.measure)).err).toBe("");
    const solo = await scoping();
    expect(solo.signAs).toBe("pm");
    expect(JSON.parse((await submit(edits[2], pm, solo.versions)).out).signedAs).toBe("pm");
    expect((await submit(edits[2], pm, solo.versions)).err).toContain(measureError);
    const next = await scoping();
    expect(next.measure.owner).toBeNull();
    expect(next.signAs).toBe("business_owner");
    expect((await call(pm, "measure", "sign", "--version", next.versions.measure)).out).toContain("signed as business owner");
    expect((await call(pm, "solo", "off", "Team joined")).out).toContain("Solo mode off");
    const latest = await scoping();
    await q.insert(t.packageSnapshot).values({ id: crypto.randomUUID(), release_id: releaseId, n: 1,
      doc_item_id: "notice", doc_version: 1, frozen_by: pm.email, person_id: pm.personId, frozen_at: new Date().toISOString() });
    expect(await change(pm, "item", "add", requirement, freshItem)).toContain("unfrozen");
    expect((await scoping()).versions.item).toBeUndefined();
    expect(await change(pm, "pack", "record", { ...item, key: "C-2" }, latest.versions.pack.new)).toContain(stageError);
    expect(await change(pm, "staff-rule", "unused", rule, latest.versions["staff-rule"]["SR-4"])).toContain("unfrozen");
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
}
