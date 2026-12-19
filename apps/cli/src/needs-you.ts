import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Store } from "./db/store.ts";

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export async function queueNotification(store: Store, person: string, kind: string, mailKind: string, ref: string, created_at: string) {
  const email = normalizeEmail(person);
  await store.q.insert(store.t.needsYou).values({ person_email: email, kind, ref, created_at });
  await store.q.insert(store.t.mailOutbox).values({ to_email: email, kind: mailKind, ref, created_at });
}

export async function needsYouFor(store: Store, email: string) {
  const t = store.t.needsYou;
  return await store.q.select({ kind: t.kind, ref: t.ref, created_at: t.created_at }).from(t)
    .where(and(eq(t.person_email, normalizeEmail(email)), isNull(t.done_at))).orderBy(t.created_at, t.id);
}

type Content = { subject: string; text: string };
type Mailer = { send(message: Content & { to: string }, signal: AbortSignal): Promise<void> };

function errorLabel(error: unknown) {
  if (!(error instanceof Error)) return "Error";
  const name = /^[A-Za-z]{0,48}Error$/.test(error.name) ? error.name : "Error";
  return "status" in error && typeof error.status === "number" && Number.isInteger(error.status) ? `${name} ${error.status}` : name;
}

async function deliver(mailer: Mailer, message: Content & { to: string }, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    controller.abort();
    timeout.reject(new Error("Timeout"));
  }, timeoutMs);
  try {
    await Promise.race([mailer.send(message, controller.signal), timeout.promise]);
    return null;
  } catch (error) {
    return { timedOut: controller.signal.aborted, label: controller.signal.aborted ? "TimeoutError" : errorLabel(error) };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendPendingMail(
  store: Store, mailer: Mailer,
  render: (kind: string, ref: string, store: Store) => Content | Promise<Content>,
  { now = () => new Date().toISOString(), timeoutMs = 60_000 } = {},
) {
  const t = store.t.mailOutbox;
  const rows = await store.q.select().from(t).where(isNull(t.sent_at)).orderBy(t.created_at, t.id);
  for (const row of rows) {
    const content = await render(row.kind, row.ref, store);
    const token = crypto.randomUUID();
    const claimed = now();
    const cutoff = new Date(Date.parse(claimed) - 120_000).toISOString();
    const taken = await store.q.update(t).set({ claimed_at: claimed, claim_token: token })
      .where(and(eq(t.id, row.id), isNull(t.sent_at), or(isNull(t.claimed_at), lt(t.claimed_at, cutoff))))
      .returning({ id: t.id });
    if (!taken.length) continue;

    const failure = await deliver(mailer, { ...content, to: row.to_email }, Math.min(timeoutMs, 60_000));
    // A cancelled request can still complete. Leave its claim in place until expiry.
    await store.q.update(t).set(failure ? {
      attempts: sql`${t.attempts} + 1`, last_error: failure.label,
      ...(failure.timedOut ? {} : { claimed_at: null, claim_token: null }),
    } : { sent_at: now() }).where(and(eq(t.id, row.id), eq(t.claim_token, token)));
  }
}
