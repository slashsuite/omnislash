import { createHash } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import { asStore, type Store } from "./db/store.ts";

type Db = Parameters<typeof asStore>[0];
type Identity = { google_sub: string; email: string; name: string; hd: string };

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export const SESSION_SECONDS = 12 * 3600;

export async function createSigninSession(db: Db, person: Identity, token: string, now = Date.now()) {
  return asStore(db).txn("Jasper sign-in", async (s: Store) => {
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
  });
}

export async function findSigninSession(db: Db, token: string, domain: string, now = Date.now()) {
  if (!domain || !token) return null;
  const s = asStore(db);
  const { signinPerson: p, signinSession: sessions } = s.t;
  const rows = await s.q.select({ personId: p.id, email: p.email, name: p.name }).from(sessions)
    .innerJoin(p, eq(p.id, sessions.person_id))
    .where(and(eq(sessions.token_sha256, digest(token)), gt(sessions.expires_at, new Date(now).toISOString()), eq(p.hd, domain)));
  return (rows[0] ?? null) as { personId: number; email: string; name: string } | null;
}

export async function deleteSigninSession(db: Db, token: string) {
  const s = asStore(db);
  await s.q.delete(s.t.signinSession).where(eq(s.t.signinSession.token_sha256, digest(token)));
}
