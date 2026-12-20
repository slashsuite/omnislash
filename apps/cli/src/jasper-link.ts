import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { asStore, type Store } from "./db/store.ts";
import { readIncident } from "./incident.ts";
import { ioRouting, type StaffDirectory } from "./staff.ts";

type Db = Database | Store;

export async function createLink(db: Db, kind: "incident", target: string): Promise<string> {
  const store = asStore(db);
  const id = randomBytes(32).toString("base64url");
  await store.q.insert(store.t.jasperLink).values({ id, kind, target, created_at: new Date().toISOString() });
  return id;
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
