import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { asStore, type Store } from "./db/store.ts";
import { readIncident } from "./incident.ts";
import { ioRouting, type StaffDirectory } from "./staff.ts";

type Db = Database | Store;

export async function createLink(db: Db, kind: "incident", target: string, mailId?: number): Promise<string> {
  const store = asStore(db);
  const id = randomBytes(32).toString("base64url");
  const links = store.t.jasperLink;
  // Concurrent senders can render the same message before either claims it.
  const [created] = await store.q.insert(links).values({
    id, kind, target, mail_id: mailId ?? null, created_at: new Date().toISOString(),
  }).onConflictDoNothing({ target: links.mail_id }).returning({ id: links.id });
  if (created) return created.id;
  if (mailId === undefined) throw new Error("Link was not saved");
  const [existing] = await store.q.select().from(links).where(eq(links.mail_id, mailId));
  if (existing?.kind !== kind || existing.target !== target) throw new Error("Mail link target mismatch");
  return existing.id;
}

export async function openLink(db: Db, directory: StaffDirectory, id: string, viewerEmail: string, at?: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
  const store = asStore(db);
  const links = store.t.jasperLink;
  const [link] = await store.q.select().from(links).where(eq(links.id, id));
  switch (link?.kind) {
    case "incident": {
      const incident = await readIncident(store, link.target, viewerEmail, await ioRouting(store, directory, at));
      return incident ? { kind: "incident" as const, incident } : null;
    }
    default:
      return null;
  }
}
