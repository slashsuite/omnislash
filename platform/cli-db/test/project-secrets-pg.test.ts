// Project secrets on Postgres: migration 0011 applies, and a rotate and a remove of the same name
// that run at once end as one of the two serial orders would: no version survives the remove.
// Real local cluster over a unix socket (the ob 325 harness), no network, no live DB.
import { randomBytes } from "node:crypto";
import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { readProjectSecret, removeProjectSecret, rotateProjectSecret, setProjectSecret } from "../../../apps/cli/src/project-secrets.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { registerTestProject } from "../../../apps/cli/test/helpers.ts";

test("a rotate racing a remove of the same project secret leaves no version behind on postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    const key = randomBytes(32);
    const now = () => Date.now();
    const project = await registerTestProject(store, { name: "pgsecrets", kind: "side" });
    const t = store.t.projectSecret;
    for (let i = 0; i < 25; i++) {
      const name = `TOKEN_${i}`;
      expect((await setProjectSecret(store, key, { projectId: project.id, name, value: "one", by: "alice", now })).ok).toBe(true);
      const [rotated, removed] = await Promise.all([
        rotateProjectSecret(store, key, { projectId: project.id, name, value: "two", by: "bob", now }),
        removeProjectSecret(store, { projectId: project.id, name }),
      ]);
      // Remove first: rotate finds nothing. Rotate first: remove deletes both versions.
      expect(removed).toBe(rotated.ok ? 2 : 1);
      expect(await readProjectSecret(store, key, { projectId: project.id, name, now })).toBeNull();
    }
    expect(await store.q.select({ name: t.name }).from(t)).toEqual([]);
  } finally {
    await store.close?.();
    await lease.release();
  }
}, 60_000);
