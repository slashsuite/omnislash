import { randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lte } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { digest, smokeSubject } from "./jasper-signin.ts";

export const CLI_SESSION_DAYS = 14;

const iso = (time: number) => new Date(time).toISOString();
const secret = () => randomBytes(32).toString("hex");

// Bound each process's work, including misses. Keep no attacker-controlled keys.
export function minuteLimit(max: number) {
  let until = 0, remaining = 0;
  return (now = Date.now()) => {
    if (now >= until) {
      until = now + 60000;
      remaining = max;
    }
    return remaining-- > 0;
  };
}

export async function startApproval(s: Store, now = Date.now()) {
  const a = s.t.cliApproval;
  const device = secret();
  const code = randomBytes(5).toString("hex").toUpperCase();
  await s.q.delete(a).where(lte(a.expires_at, iso(now)));
  await s.q.insert(a).values({ device_hash: digest(device), code_hash: digest(code), expires_at: iso(now + 600000) });
  return { device, code };
}

export async function approve(s: Store, personId: number, code: string, now = Date.now()) {
  if (await smokeSubject(s, personId)) return false;
  const a = s.t.cliApproval;
  const rows = await s.q.update(a).set({ person_id: personId }).where(and(
    eq(a.code_hash, digest(code.trim().toUpperCase())), isNull(a.person_id), gt(a.expires_at, iso(now)),
  )).returning();
  return rows.length === 1;
}

export function redeem(s: Store, device: string, now = Date.now()) {
  return s.txn("Redeem command line approval", async tx => {
    const a = tx.t.cliApproval;
    const [row] = await tx.q.delete(a).where(and(eq(a.device_hash, digest(device)),
      isNotNull(a.person_id), gt(a.expires_at, iso(now)))).returning();
    if (!row?.person_id || await smokeSubject(tx, row.person_id)) return null;
    const token = secret();
    await tx.q.insert(tx.t.signinSession).values({
      kind: "cli", token_sha256: digest(token), person_id: row.person_id, created_at: iso(now),
      expires_at: iso(now + CLI_SESSION_DAYS * 24 * 60 * 60 * 1000),
    });
    return token;
  });
}

export async function cliSessions(s: Store, personId: number, revoke?: string) {
  const t = s.t.signinSession;
  const own = and(eq(t.kind, "cli"), eq(t.person_id, personId), gt(t.expires_at, iso(Date.now())));
  if (revoke) await s.q.delete(t).where(and(own, eq(t.token_sha256, revoke)));
  return s.q.select({ id: t.token_sha256, created: t.created_at, expires: t.expires_at }).from(t).where(own);
}
