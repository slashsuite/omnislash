import { createHash, randomBytes } from "node:crypto";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { digest } from "./jasper-signin.ts";
import { timeoutFromEnv } from "./deadline.ts";

const issuer = "https://accounts.google.com";
const opaque = () => randomBytes(32).toString("base64url");
type Role = "work" | "proposed";
type Proof = { subject: string; email: string; expires: number; verified: number };
type Query = Store["q"];
type Provider = {
  clientId: string;
  domain: string;
  // Only a trusted exchange can supply signature-verified claims. No live adapter.
  exchange(code: string, verifier: string): Promise<Record<string, unknown>>;
};

function requireLink(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid sign-in link");
}

function challenge(role: Role) {
  const verifier = opaque();
  const request = Object.freeze({
    role, state: opaque(), nonce: opaque(), max_age: 0, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return { request, verifier };
}

// Test-only. Before activation legacy enrollment must also serialize and check
// reservations. A later legacy upsert can still create a second owner today.
export function signinLink(store: Store, { clientId, domain, exchange }: Provider, clock = Date.now) {
  requireLink(clientId && domain);
  const { signinSession: sessions, signinPerson: people, signinIdentity: identities } = store.t;

  async function binding(q: Query, hash: string, lock = false) {
    const query = q.select({ session: sessions, person: people }).from(sessions)
      .innerJoin(people, eq(people.id, sessions.person_id))
      .where(and(eq(sessions.token_sha256, hash), eq(sessions.kind, "web")));
    const [row] = lock
      ? await (query as unknown as { for(mode: "update"): Promise<Awaited<typeof query>> }).for("update")
      : await query;
    requireLink(row);
    const { session, person } = row;
    const now = clock();
    requireLink(Date.parse(session.created_at) <= now && now < Date.parse(session.expires_at));
    requireLink(person.hd === domain && person.email.endsWith("@" + domain.toLowerCase()) &&
      person.google_sub !== "jasper-smoke");
    return row;
  }

  type Attempt = {
    owner: Awaited<ReturnType<typeof binding>>;
    started: number;
    leg?: ReturnType<typeof challenge>;
    work?: Proof;
    proposed?: Proof;
    confirmation?: string;
  };
  const attempts = new Map<string, Attempt>();

  function fresh(id: string, a: Attempt) {
    const now = clock();
    requireLink(attempts.get(id) === a && now >= a.started && now < a.started + 300_000 &&
      now < Date.parse(a.owner.session.expires_at) &&
      (!a.work || now < a.work.expires) && (!a.proposed || now < a.proposed.expires));
  }

  function lookup(id: string, token: string) {
    const a = attempts.get(id);
    requireLink(a && token && digest(token) === a.owner.session.token_sha256);
    fresh(id, a);
    return a;
  }

  async function check(id: string, a: Attempt, q = store.q, lock = false) {
    const current = await binding(q, a.owner.session.token_sha256, lock);
    requireLink(JSON.stringify(current) === JSON.stringify(a.owner));
    fresh(id, a);
  }

  async function start(token: string) {
    requireLink(token);
    const owner = await binding(store.q, digest(token));
    const started = clock();
    for (const [id, a] of attempts) if (started >= a.started + 300_000) attempts.delete(id);
    requireLink(attempts.size < 256);
    const id = opaque();
    const leg = challenge("work");
    attempts.set(id, { owner, started, leg });
    return { id, request: leg.request };
  }

  async function prove(id: string, token: string, role: Role, state: string, code: string) {
    const a = lookup(id, token);
    const leg = a.leg;
    requireLink(leg && leg.request.role === role && leg.request.state === state && typeof code === "string" && code);
    delete a.leg;
    try {
      await check(id, a);
      const claims = await exchange(code, leg.verifier);
      await check(id, a);
      const { iss, aud, azp, nonce, auth_time, exp, sub, email, hd, name } = claims;
      const verified = clock();
      requireLink((iss === issuer || iss === "accounts.google.com") && nonce === leg.request.nonce);
      requireLink(Array.isArray(aud)
        ? aud.every(x => typeof x === "string") && aud.includes(clientId) && azp === clientId
        : aud === clientId && (azp === undefined || azp === clientId));
      requireLink(typeof auth_time === "number" && Number.isSafeInteger(auth_time) &&
        auth_time * 1000 > a.started && auth_time * 1000 <= verified &&
        typeof exp === "number" && Number.isSafeInteger(exp) && exp * 1000 > verified);
      requireLink(typeof sub === "string" && /^[\x21-\x7e]{1,255}$/.test(sub) && sub !== "jasper-smoke");
      requireLink(typeof email === "string" && /^[^@\s\0]+@[^@\s\0]+$/.test(email) && claims.email_verified === true);
      const proof = { subject: sub, email, verified, expires: exp * 1000 };
      const p = a.owner.person;
      if (role === "work") {
        requireLink(sub === p.google_sub && email.toLowerCase() === p.email && hd === domain &&
          (typeof name === "string" ? name : email) === p.name);
        a.work = proof;
        a.leg = challenge("proposed");
        return { request: a.leg.request };
      }
      requireLink(a.work && sub !== a.work.subject);
      a.proposed = proof;
      a.confirmation = opaque();
      return { preview: Object.freeze({
        work: a.work.email, proposed: email, confirmation: a.confirmation,
        effect: "Reserve this login for your existing account. Your work profile and permissions stay unchanged. Sign-in stays disabled for this login.",
      }) };
    } catch {
      attempts.delete(id);
      throw new Error("Sign-in proof failed");
    }
  }

  async function cancel(id: string, token: string) {
    const a = lookup(id, token);
    await check(id, a);
    attempts.delete(id);
  }

  async function confirm(id: string, token: string, confirmation: string) {
    const a = lookup(id, token);
    const { work, proposed } = a;
    requireLink(work && proposed && a.confirmation && confirmation === a.confirmation);
    delete a.confirmation;
    const reserve = async (q: Query) => {
      await check(id, a, q, store.kind === "postgres");
      const subjects = [work.subject, proposed.subject];
      const legacy = await q.select().from(people).where(inArray(people.google_sub, subjects));
      requireLink(legacy.length === 1 && legacy[0]?.id === a.owner.person.id);
      const reserved = await q.select().from(identities).where(and(
        eq(identities.issuer, issuer), inArray(identities.subject, subjects)));
      requireLink(reserved.every(r => r.subject === work.subject &&
        r.person_id === a.owner.person.id && r.revoked_at === null));
      fresh(id, a);
      await q.insert(identities).values({
        issuer, subject: proposed.subject, person_id: a.owner.person.id,
        verified_email: proposed.email, verified_at: new Date(proposed.verified).toISOString(),
      });
      fresh(id, a);
    };
    try {
      if (store.kind === "sqlite") {
        await store.txn("Reserve sign-in", tx => reserve(tx.q));
      } else {
        // Wait for actual settlement. A store deadline can return before COMMIT.
        type Pg = Query & { execute(statement: SQL): Promise<unknown> };
        const pg = store.q as unknown as { transaction(fn: (q: Pg) => Promise<void>): Promise<void> };
        await pg.transaction(async q => {
          const timeout = timeoutFromEnv("OMNISLASH_STORE_TIMEOUT_MS", 30_000);
          await q.select({ timeout: sql`value` }).from(sql`set_config('statement_timeout', ${timeout + "ms"}, true) as value`);
          // Cover absent subjects as well as existing rows while legacy writers run.
          await q.execute(sql`lock table ${people}, ${identities} in share row exclusive mode`);
          await reserve(q);
        });
      }
    } finally {
      attempts.delete(id);
    }
  }

  return { start, prove, cancel, confirm };
}
