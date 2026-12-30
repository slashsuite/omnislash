import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, sql, type SQL } from "drizzle-orm";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createSigninSession, deleteSigninSession, digest, findSigninSession } from "../../../apps/cli/src/jasper-signin.ts";
import { signinLink } from "../../../apps/cli/src/signin-link.ts";
import { freshDbPath, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";

const issuer = "https://accounts.google.com";
const domain = "example.test";
const work = { google_sub: "work", email: "sam@example.test", hd: domain, name: "Sam" };
const personal = { sub: "personal", email: "sam@private.test" };
const epoch = Date.parse("2026-12-30T10:00:00Z");
const stamp = new Date(epoch).toISOString();
type Claims = Record<string, unknown>;
type Request = Awaited<ReturnType<ReturnType<typeof signinLink>["start"]>>["request"];

function fixture(store: Store, token = "first", sub = work.google_sub) {
  let now = epoch;
  const codes = new Map<string, { challenge: string; claims: Claims }>();
  const service = signinLink(store, {
    clientId: "client", domain,
    async exchange(code, verifier) {
      const issued = codes.get(code);
      codes.delete(code);
      if (!issued || createHash("sha256").update(verifier).digest("base64url") !== issued.challenge)
        throw new Error("Unrecognized code");
      return issued.claims;
    },
  }, () => now);
  function issue(request: Request, changes: Claims = {}) {
    now += 1000;
    const code = crypto.randomUUID();
    codes.set(code, { challenge: request.code_challenge, claims: {
      iss: issuer, nonce: request.nonce, email_verified: true, exp: now / 1000 + 600,
      aud: "client", auth_time: now / 1000,
      ...(request.role === "work" ? { ...work, sub, iss: "accounts.google.com" } : personal),
      ...changes,
    } });
    return code;
  }
  const start = () => service.start(token);
  const prove = (id: string, request: Request, changes?: Claims) =>
    service.prove(id, token, request.role, request.state, issue(request, changes));
  async function preview(changes?: Claims) {
    const { id, request } = await start();
    const second = (await prove(id, request)).request!;
    expect(second.role).toBe("proposed");
    expect(second.state).not.toBe(request.state);
    expect(second.nonce).not.toBe(request.nonce);
    expect(second.code_challenge).not.toBe(request.code_challenge);
    const result = (await prove(id, second, changes)).preview!;
    return { id, result, confirm: () => service.confirm(id, token, result.confirmation) };
  }
  return { start, issue, prove, preview, service, advance(ms: number) { now += ms; } };
}

for (const kind of ["sqlite", "postgres"] as const) describe(kind, () => {
  function scenario(title: string, body: (a: Store, b: Store, id: number, other: number, reopen: () => Promise<Store>) => Promise<void>) {
    test(title, async () => {
      const pg = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
      const opts = pg ? { kind, connection: { ...pg.options } } : { kind, path: freshDbPath() };
      const stores: Store[] = [];
      async function open() {
        const s = await openStore(opts);
        stores.push(s);
        return s;
      }
      async function close() {
        for (const s of stores.splice(0)) await s.close();
      }
      try {
        const a = await open();
        const b = await open();
        const id = await createSigninSession(a, work, "first", epoch);
        const other = await createSigninSession(b, { ...work, google_sub: "other" }, "second", epoch);
        await body(a, b, id, other, async () => { await close(); return open(); });
      } finally {
        await close();
        await pg?.drop();
      }
    }, spawnBudget(3));
  }

  scenario("preview and explicit confirmation preserve work history and grant no access", async (a, b, id, other, reopen) => {
    const t = a.t;
    await a.q.insert(t.initiative).values({ key: "demo", seq: 1, title: "Demo", business: "Demo", created_at: stamp });
    await a.q.insert(t.initiativeRelease).values({ id: "release", initiative_key: "demo", seq: 1, stage: 1,
      state: "active", opened_at: stamp, stage_entered_at: stamp });
    await a.q.insert(t.packageSnapshot).values({ id: "snapshot", release_id: "release", n: 1, doc_item_id: "doc",
      doc_version: 1, frozen_by: work.name, person_id: id, frozen_at: stamp });
    await a.q.insert(t.snapshotSignature).values({ snapshot_id: "snapshot", decision: "plan_signed",
      person_id: id, signed_at: stamp, key_id: "key", record_version: "1", hmac: "synthetic" });
    await a.q.insert(t.staffRole).values({ email: work.email, role: "admin", set_by: "demo", set_at: stamp });
    await a.q.insert(t.projectRole).values({ initiative_key: "demo", email: work.email, role: "lead",
      assigned_by: "demo", assigned_at: stamp });
    const history = async (s: Store) => Promise.all([s.t.signinPerson, s.t.signinSession, s.t.snapshotSignature,
      s.t.staffRole, s.t.projectRole].map(table => s.q.select().from(table)));
    const before = await history(a);
    const f = fixture(a);
    const { id: attempt, result, confirm } = await f.preview({ aud: ["client", "another"], azp: "client" });
    expect(Object.isFrozen(result)).toBe(true);
    expect(result).toMatchObject({ work: work.email, proposed: personal.email });
    expect(result.effect).toContain("Reserve");
    await expect(f.service.confirm(attempt, "second", result.confirmation)).rejects.toThrow();
    await expect(f.service.confirm(attempt, "first", "wrong")).rejects.toThrow();
    await expect(fixture(b).service.confirm(attempt, "first", result.confirmation)).rejects.toThrow();
    expect(await b.q.select().from(b.t.signinIdentity)).toEqual([]);
    await confirm();
    await expect(confirm()).rejects.toThrow();
    const s = await reopen();
    expect(await history(s)).toEqual(before);
    expect(await s.q.select().from(s.t.signinIdentity)).toEqual([{ issuer, subject: personal.sub, person_id: id,
      verified_email: personal.email, verified_at: new Date(epoch + 2000).toISOString(), revoked_at: null }]);
    expect(await findSigninSession(s, personal.sub, domain, epoch)).toBeNull();
    expect((await findSigninSession(s, "first", domain, epoch))?.personId).toBe(id);
    expect((await findSigninSession(s, "second", domain, epoch))?.personId).toBe(other);
    // Activation blocker: the legacy writer still ignores a prior reservation.
    const later = await createSigninSession(s, { ...work, google_sub: personal.sub }, "later", epoch);
    expect(later).not.toBe(id);
    await expect((await fixture(s, "later", personal.sub).preview({ sub: "new" })).confirm()).rejects.toThrow();
  });

  scenario("rejects untrusted, stale, unrelated, mixed and replayed proofs", async a => {
    const f = fixture(a);
    for (const claims of [{ sub: "other" }, { name: "Else" }, { hd: "private.test" }, { email: personal.email },
      { nonce: "wrong" }, { iss: "https://other.test" }, { aud: "other" }, { azp: "other" },
      { aud: ["client"] }, { email_verified: false }, { exp: epoch / 1000 }, { auth_time: epoch / 1000 },
      { auth_time: epoch / 1000 + 600 }, { auth_time: undefined }]) {
      const { id, request } = await f.start();
      await expect(f.prove(id, request, claims)).rejects.toThrow();
      await expect(f.prove(id, request)).rejects.toThrow();
    }
    for (const changes of [{ sub: "work" }, { sub: "jasper-smoke" }, { email_verified: false }, { sub: "" },
      { iss: "other" }, { nonce: "bad" }, { auth_time: epoch / 1000 }])
      await expect(f.preview(changes)).rejects.toThrow();
    const x = await f.start();
    const y = await f.start();
    await expect(f.prove(x.id, y.request)).rejects.toThrow();
    await expect(f.service.prove(x.id, "first", "proposed", x.request.state, f.issue(x.request))).rejects.toThrow();
    await expect(f.service.prove(x.id, "first", "work", x.request.state, f.issue(y.request))).rejects.toThrow();
    await f.prove(y.id, y.request);
    await expect(f.prove(y.id, y.request)).rejects.toThrow();
    await createSigninSession(a, { ...work, google_sub: "jasper-smoke" }, "smoke", epoch);
    await expect(f.service.start("smoke")).rejects.toThrow();
    expect(await a.q.select().from(a.t.signinIdentity)).toEqual([]);
  });

  scenario("cancellation, expiry and session or profile changes invalidate confirmation", async (a, b, id, other) => {
    const f = fixture(a);
    const cancelled = await f.preview();
    await f.service.cancel(cancelled.id, "first");
    await expect(cancelled.confirm()).rejects.toThrow();
    const stale = await f.preview({ exp: epoch / 1000 + 10 });
    f.advance(10_000);
    await expect(stale.confirm()).rejects.toThrow();
    const expired = await f.preview();
    f.advance(300_000);
    await expect(expired.confirm()).rejects.toThrow();
    const t = b.t.signinSession;
    for (const change of [{ kind: "cli" }, { person_id: other }, { created_at: new Date(epoch - 1).toISOString() },
      { expires_at: stamp }]) {
      const p = await f.preview();
      await b.q.update(t).set(change).where(eq(t.token_sha256, digest("first")));
      await expect(p.confirm()).rejects.toThrow();
      await deleteSigninSession(b, "first", change.kind === "cli" ? "cli" : "web");
      await createSigninSession(b, work, "first", epoch);
    }
    const p = await f.preview();
    await b.q.update(b.t.signinPerson).set({ name: "Changed" }).where(eq(b.t.signinPerson.id, id));
    await expect(p.confirm()).rejects.toThrow();
    await deleteSigninSession(b, "first");
    await expect(f.start()).rejects.toThrow();
    expect(await b.q.select().from(b.t.signinIdentity)).toEqual([]);
  });

  scenario("legacy first, permanent reservations and revoked work bindings fail closed", async (a, b, id, other) => {
    const f = fixture(a);
    const p = await f.preview();
    await createSigninSession(b, { ...work, google_sub: personal.sub }, "later", epoch);
    await expect(p.confirm()).rejects.toThrow();
    const t = b.t.signinIdentity;
    const row = { issuer, verified_email: work.email, verified_at: stamp, person_id: id };
    for (const [subject, revoked_at] of [["held", null], ["revoked", stamp]] as const) {
      const attempt = await f.preview({ sub: subject });
      await b.q.insert(t).values({ ...row, subject, revoked_at });
      await expect(attempt.confirm()).rejects.toThrow();
    }
    await b.q.insert(t).values({ ...row, subject: work.google_sub, revoked_at: stamp });
    await b.q.insert(t).values({ ...row, subject: "other" });
    expect(other).not.toBe(id);
    await expect((await f.preview({ sub: "new" })).confirm()).rejects.toThrow();
    await expect((await fixture(b, "second", "other").preview({ sub: "new" })).confirm()).rejects.toThrow();
    expect(await b.q.select().from(t)).toHaveLength(4);
  });

  scenario("a failed insert rolls back and consumes confirmation across reopen", async (a, b, id, _other, reopen) => {
    const attempt = await fixture(a).preview();
    if (a.sqlite) {
      a.sqlite.exec("CREATE TRIGGER reject_link AFTER INSERT ON signin_identity BEGIN SELECT RAISE(ABORT, 'fixture'); END");
    } else {
      const pg = a.q as unknown as { execute(statement: SQL): Promise<unknown> };
      await pg.execute(sql`CREATE FUNCTION reject_link() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'fixture'; END; $$`);
      await pg.execute(sql`CREATE TRIGGER reject_link AFTER INSERT ON signin_identity
        FOR EACH ROW EXECUTE FUNCTION reject_link()`);
    }
    await expect(attempt.confirm()).rejects.toThrow();
    await expect(attempt.confirm()).rejects.toThrow("Invalid sign-in link");
    expect(await b.q.select().from(b.t.signinIdentity)).toEqual([]);
    const s = await reopen();
    expect(await s.q.select().from(s.t.signinIdentity)).toEqual([]);
    expect((await findSigninSession(s, "first", domain, epoch))?.personId).toBe(id);
  });

  scenario("confirmation rechecks expiry after waiting for a writer", async (a, b) => {
    const f = fixture(a);
    const attempt = await f.preview();
    a.sqlite?.exec("PRAGMA busy_timeout = 0");
    const { pending } = await b.txn("hold writer", async tx => {
      const people = tx.t.signinPerson;
      await tx.q.update(people).set({ name: work.name }).where(eq(people.google_sub, work.google_sub));
      const pending = attempt.confirm().then(() => "saved", (e: Error) => e.message);
      if (tx.kind === "postgres") {
        const deadline = performance.now() + 3000;
        for (;;) {
          const [lock] = await tx.q.select({
            waiting: sql<boolean>`exists(select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid)))`,
          }).from(people);
          if (lock?.waiting) break;
          if (performance.now() >= deadline) throw new Error("Confirmation did not wait");
          await Bun.sleep(5);
        }
      }
      f.advance(300_000);
      return { pending };
    });
    expect(await pending).toBe("Invalid sign-in link");
    expect(await a.q.select().from(a.t.signinIdentity)).toEqual([]);
  });

  scenario("simultaneous confirmations have one winner", async (a, b, id, other) => {
    a.sqlite?.exec("PRAGMA busy_timeout = 0");
    b.sqlite?.exec("PRAGMA busy_timeout = 0");
    const x = await fixture(a).preview();
    const y = await fixture(b, "second", "other").preview();
    const outcomes = await Promise.allSettled([x.confirm(), y.confirm()]);
    expect(outcomes.filter(r => r.status === "fulfilled")).toHaveLength(1);
    const rows = await a.q.select().from(a.t.signinIdentity);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.person_id).toBe(outcomes[0]?.status === "fulfilled" ? id : other);
  });
});
