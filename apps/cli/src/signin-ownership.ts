import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { timeoutFromEnv } from "./deadline.ts";

export const googleIssuer = "https://accounts.google.com";
type Query = Store["q"];

// Both provider spellings share the existing subject namespace. Only a
// person can establish ownership. A reservation can veto it, never grant it.
export async function signinOwner(q: Query, tables: Store["t"], subject: string) {
  const { signinPerson: people, signinIdentity: identities } = tables;
  const [person] = await q.select({ id: people.id }).from(people).where(eq(people.google_sub, subject));
  const [binding] = await q.select().from(identities).where(and(
    eq(identities.issuer, googleIssuer), eq(identities.subject, subject)));
  if (binding && (binding.revoked_at !== null || binding.person_id !== person?.id))
    throw new Error("Sign-in ownership conflict");
  return person?.id;
}

export function withSigninOwnership<T>(store: Store, body: (q: Query) => Promise<T>): Promise<T> {
  if (store.kind === "sqlite") return store.txn("Sign-in ownership", tx => body(tx.q));

  // A Store deadline can reject while a commit is still pending. Bound the
  // statements on the server and await settlement, including for smoke cleanup.
  type Pg = Query & { execute(statement: SQL): Promise<unknown> };
  const pg = store.q as unknown as { transaction(fn: (q: Pg) => Promise<T>): Promise<T> };
  return pg.transaction(async q => {
    // A repeatable-read snapshot taken by set_config would predate the lock wait.
    await q.execute(sql`set transaction isolation level read committed`);
    const timeout = timeoutFromEnv("OMNISLASH_STORE_TIMEOUT_MS", 30_000);
    await q.select({ timeout: sql`value` }).from(sql`set_config('statement_timeout', ${timeout + "ms"}, true) as value`);
    // Lock in one order before either lookup, including for absent subjects.
    await q.execute(sql`lock table ${store.t.signinPerson}, ${store.t.signinIdentity} in share row exclusive mode`);
    return body(q);
  });
}
