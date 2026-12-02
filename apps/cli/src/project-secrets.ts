// OS-11: a shared project's secrets, the store half. Each project holds named secrets; a user reaches them
// through their API token's grant (the `env` family plus the project), never through a .env file.
//
// One row per VERSION in `project_secret`, encrypted with this host's master key exactly as the owner's
// personal `secret` table is (secrets.ts: AES-256-GCM, a random iv per row, the GCM tag). The owner's personal
// store, KNOWN_SECRETS and the /secrets routes are untouched: this is a separate table under a separate route.
//
// The lifecycle, made here so a client never has to know it:
//   set     a NEW name only, as version 1. An existing name is refused: replacing a value is a rotate.
//   rotate  an EXISTING name only: writes version n+1 and retires version n (`retired_at = now`).
//   read    the current version, or a named one; a retired version reads for 24 hours after it was retired, so
//           a deploy that started before the rotate can finish, and then it is gone.
//   remove  every version of the name.
// Each rotate prunes the versions retired more than 24 hours ago. Every function takes the clock, so a test
// moves time on without sleeping.
//
// No value is logged, returned in a list or put in an error message here. The plaintext is bound to nothing
// but encrypt(); what reaches the database driver is base64 ciphertext.
import { and, asc, eq, isNull, isNotNull, lte } from "drizzle-orm";
import { decrypt, encrypt } from "./secrets.ts";
import type { Store } from "./db/store.ts";

/** How long a retired version stays readable after a rotate. */
const RETIRED_VERSION_TTL_MS = 24 * 60 * 60 * 1000;

type Clock = () => number;

/** One name in a project's list: its current version and who wrote it. Never a value or a ciphertext. */
export interface ProjectSecretListRow {
  name: string;
  version: number;
  created_by: string;
  created_at: string;
}

interface ProjectSecretValue {
  name: string;
  version: number;
  value: string;
  /** Null on the current version; when it was retired otherwise. */
  retired_at: string | null;
}

type SetProjectSecretResult = { ok: true; version: number; created_at: string } | { ok: false; version: number };
type RotateProjectSecretResult = { ok: true; version: number; retired_version: number; created_at: string } | { ok: false };

const iso = (ms: number): string => new Date(ms).toISOString();

/** The project's secrets, current versions only, by name. Selects no ciphertext column. */
export async function listProjectSecrets(store: Store, projectId: string): Promise<ProjectSecretListRow[]> {
  const t = store.t.projectSecret;
  return (await store.q
    .select({ name: t.name, version: t.version, created_by: t.created_by, created_at: t.created_at })
    .from(t)
    .where(and(eq(t.project_id, projectId), isNull(t.retired_at)))
    .orderBy(asc(t.name))) as ProjectSecretListRow[];
}

/**
 * Decrypt one secret: the current version when `version` is undefined, else that version, which a retired one
 * answers only while it was retired less than 24 hours ago. Null when there is nothing to answer.
 */
export async function readProjectSecret(
  store: Store,
  key: Buffer,
  req: { projectId: string; name: string; version?: number | undefined; now: Clock },
): Promise<ProjectSecretValue | null> {
  const t = store.t.projectSecret;
  const rows = (await store.q
    .select({ version: t.version, ciphertext: t.ciphertext, iv: t.iv, auth_tag: t.auth_tag, retired_at: t.retired_at })
    .from(t)
    .where(and(eq(t.project_id, req.projectId), eq(t.name, req.name), req.version === undefined ? isNull(t.retired_at) : eq(t.version, req.version)))
    .limit(1)) as Array<{ version: number; ciphertext: string; iv: string; auth_tag: string; retired_at: string | null }>;
  const row = rows[0];
  if (!row) return null;
  if (row.retired_at !== null && row.retired_at <= iso(req.now() - RETIRED_VERSION_TTL_MS)) return null;
  const value = decrypt({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag }, key);
  return { name: req.name, version: row.version, value, retired_at: row.retired_at };
}

/**
 * Serialise the writes to one project's secrets. SQLite's BEGIN IMMEDIATE already does; on Postgres (READ
 * COMMITTED) the project row lock keeps a rotate and a remove of the same name from interleaving, which would
 * otherwise leave a version alive after a remove that answered "every version went".
 */
async function lockProject(tx: Store, projectId: string): Promise<void> {
  if (tx.kind !== "postgres") return;
  await (tx.q as unknown as { select: (f: unknown) => { from: (t: unknown) => { where: (w: unknown) => { for: (m: string) => Promise<unknown> } } } })
    .select({ id: tx.t.project.id })
    .from(tx.t.project)
    .where(eq(tx.t.project.id, projectId))
    .for("update");
}

async function currentVersion(store: Store, projectId: string, name: string): Promise<number | null> {
  const t = store.t.projectSecret;
  const rows = (await store.q
    .select({ version: t.version })
    .from(t)
    .where(and(eq(t.project_id, projectId), eq(t.name, name), isNull(t.retired_at)))
    .limit(1)) as Array<{ version: number }>;
  return rows[0]?.version ?? null;
}

/** Store a NEW name as version 1. A name that already has a current version is refused as `exists`. */
export async function setProjectSecret(
  store: Store,
  key: Buffer,
  req: { projectId: string; name: string; value: string; by: string; now: Clock },
): Promise<SetProjectSecretResult> {
  const enc = encrypt(req.value, key);
  const created_at = iso(req.now());
  return store.txn("set a project secret", async (s) => {
    await lockProject(s, req.projectId);
    const current = await currentVersion(s, req.projectId, req.name);
    if (current !== null) return { ok: false, version: current } as const;
    // remove deletes every version, so a name with no current version has no rows at all: it starts at 1.
    const version = 1;
    await s.q.insert(s.t.projectSecret).values({
      project_id: req.projectId,
      name: req.name,
      version,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      auth_tag: enc.authTag,
      created_by: req.by,
      created_at,
      retired_at: null,
    });
    return { ok: true, version, created_at } as const;
  });
}

/** Write version n+1 of an EXISTING name, retire version n, and prune versions retired over 24 hours ago. */
export async function rotateProjectSecret(
  store: Store,
  key: Buffer,
  req: { projectId: string; name: string; value: string; by: string; now: Clock },
): Promise<RotateProjectSecretResult> {
  const enc = encrypt(req.value, key);
  const nowMs = req.now();
  const created_at = iso(nowMs);
  return store.txn("rotate a project secret", async (s) => {
    const t = s.t.projectSecret;
    await lockProject(s, req.projectId);
    const current = await currentVersion(s, req.projectId, req.name);
    if (current === null) return { ok: false } as const;
    const version = current + 1;
    await s.q.update(t).set({ retired_at: created_at }).where(and(eq(t.project_id, req.projectId), eq(t.name, req.name), eq(t.version, current)));
    await s.q.insert(t).values({
      project_id: req.projectId,
      name: req.name,
      version,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      auth_tag: enc.authTag,
      created_by: req.by,
      created_at,
      retired_at: null,
    });
    await s.q
      .delete(t)
      .where(and(eq(t.project_id, req.projectId), eq(t.name, req.name), isNotNull(t.retired_at), lte(t.retired_at, iso(nowMs - RETIRED_VERSION_TTL_MS))));
    return { ok: true, version, retired_version: current, created_at } as const;
  });
}

/** Delete every version of a name. Returns how many rows went; 0 means the name was not there. */
export async function removeProjectSecret(store: Store, req: { projectId: string; name: string }): Promise<number> {
  return store.txn("remove a project secret", async (s) => {
    const t = s.t.projectSecret;
    await lockProject(s, req.projectId);
    const where = and(eq(t.project_id, req.projectId), eq(t.name, req.name));
    const rows = (await s.q.select({ version: t.version }).from(t).where(where)) as Array<{ version: number }>;
    if (rows.length > 0) await s.q.delete(t).where(where);
    return rows.length;
  });
}
