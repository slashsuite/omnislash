import { checkContent } from "./sensitive-check.ts";
import { createHash } from "node:crypto";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { timeoutFromEnv } from "./deadline.ts";
import { isBusyFailure } from "./db/busy.ts";
import { asStore, type Store } from "./db/store.ts";

type Db = Parameters<typeof asStore>[0];
type Identity = { google_sub: string; email: string; name: string; hd: string };

export const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const SESSION_SECONDS = 12 * 3600;

export async function createSigninSession(db: Db, person: Identity, token: string, now = Date.now()) {
  const store = asStore(db);
  const insert = async (s: Pick<Store, "q" | "t">) => {
    const { signinPerson: p, signinSession: sessions } = s.t;
    const created_at = new Date(now).toISOString();
    const profile = { email: person.email.toLowerCase(), name: person.name, hd: person.hd, last_signin_at: created_at };
    const [row] = await s.q.insert(p).values({ google_sub: person.google_sub, created_at, ...profile })
      .onConflictDoUpdate({ target: p.google_sub, set: profile }).returning({ id: p.id });
    if (!row) throw new Error("Sign-in person was not saved");
    await s.q.delete(sessions).where(lte(sessions.expires_at, created_at));
    await s.q.insert(sessions).values({
      token_sha256: digest(token), person_id: row.id, created_at,
      expires_at: new Date(now + SESSION_SECONDS * 1000).toISOString(),
    });
    return row.id as number;
  };
  if (store.kind !== "postgres" || person.google_sub !== "jasper-smoke")
    return store.txn("Jasper sign-in", insert);

  // Store deadlines reject without cancelling the transaction. Wait for the
  // actual commit or rollback before the runner can revoke this token.
  const pg = store.q as unknown as { transaction(body: (q: Store["q"]) => Promise<number>): Promise<number> };
  return pg.transaction(async q => {
    const timeout = timeoutFromEnv("OMNISLASH_STORE_TIMEOUT_MS", 30_000);
    await q.select({ timeout: sql`value` }).from(sql`set_config('statement_timeout', ${timeout + "ms"}, true) as value`);
    return insert({ q, t: store.t });
  });
}

export async function findSigninSession(db: Db, token: string, domain: string, now = Date.now(), kind: "web" | "cli" = "web") {
  if (!domain || !token) return null;
  const s = asStore(db);
  const { signinPerson: p, signinSession: sessions } = s.t;
  const rows = await s.q.select({ personId: p.id, email: p.email, name: p.name }).from(sessions)
    .innerJoin(p, eq(p.id, sessions.person_id))
    .where(and(eq(sessions.kind, kind), eq(sessions.token_sha256, digest(token)), gt(sessions.expires_at, new Date(now).toISOString()), eq(p.hd, domain)));
  return (rows[0] ?? null) as { personId: number; email: string; name: string } | null;
}

export async function deleteSigninSession(db: Db, token: string, kind: "web" | "cli" = "web") {
  const s = asStore(db);
  await s.q.delete(s.t.signinSession).where(and(eq(s.t.signinSession.kind, kind), eq(s.t.signinSession.token_sha256, digest(token))));
}

// A separate SQLite handle can still own BEGIN IMMEDIATE after the browser
// times out. Yield between attempts so the request can finish and release it.
export async function revokeSmokeSession(store: Store, token: string) {
  const until = performance.now() + 30_000;
  for (;;) {
    try {
      await deleteSigninSession(store, token);
      return;
    } catch (error) {
      if (store.kind !== "sqlite" || !isBusyFailure(error) || performance.now() >= until) throw error;
      await Bun.sleep(50);
    }
  }
}

export function journeySession() {
  let runId = crypto.randomUUID();
  while (checkContent(runId).verdict !== "pass") runId = crypto.randomUUID();
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  return { runId, token: `journey.${runId}.${secret}` };
}

export async function smokeSubject(s: Store, personId: number) {
  const p = s.t.signinPerson;
  const [row] = await s.q.select({ sub: p.google_sub }).from(p).where(eq(p.id, personId));
  if (!row) throw new Error("Missing session subject");
  return row.sub === "jasper-smoke";
}

// Called inside BEGIN IMMEDIATE or a Postgres transaction. Revocation waits
// for the same row, so a late save cannot outlive cleanup.
export async function lockJourney(s: Store, token: string, domain: string) {
  const sessions = s.t.signinSession;
  const query = s.q.select().from(sessions).where(eq(sessions.token_sha256, digest(token)));
  if (s.kind === "postgres") await (query as unknown as { for(mode: "update"): Promise<unknown> }).for("update");
  const person = await findSigninSession(s, token, domain);
  const match = /^journey\.([a-f0-9-]{36})\.[a-f0-9]{64}$/.exec(token);
  if (!person || !match || person.email !== `jasper-smoke@${domain}` || !await smokeSubject(s, person.personId))
    throw new Error("Invalid journey session");
  return { runId: match[1]!, personId: person.personId };
}
