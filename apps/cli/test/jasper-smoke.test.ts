import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { cleanupRunId } from "../../ob-dashboard/smoke/cleanup.ts";
import { openStore, type Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { cleanupSmokeRun, createSmokeRun } from "../src/jasper-smoke.ts";
import { createInitiative, openRelease } from "../src/releases.ts";
import { freshDbPath, spawnBudget } from "./helpers.ts";

const directory = { employment: async () => "active" as const };
async function signIn(s: Store, sub = "jasper-smoke") {
  return createSigninSession(s, {
    google_sub: sub, email: "jasper-smoke@example.test", name: "Smoke", hd: "example.test",
  }, sub);
}

export async function smokeStory(s: Store) {
  const { q, t } = s;
  const { initiative: i, initiativeRelease: r, releaseIntake: a } = t;
  const person = await signIn(s);
  const spoof = await signIn(s, "other");
  await expect(createSmokeRun(s, directory, spoof)).rejects.toThrow("unsafe");
  await expect(createSmokeRun(s, directory, person, async (tx, run) => {
    expect(await tx.q.select().from(i).where(eq(i.smoke_run_id, run.runId))).toHaveLength(1);
    throw new Error("abort creation");
  })).rejects.toThrow("abort creation");
  for (const table of [i, r, a]) expect(await q.select().from(table)).toEqual([]);

  const first = await createSmokeRun(s, directory, person);
  const second = await createSmokeRun(s, directory, person);
  const fields = { title: "Synthetic label request", business: "Dispatch" };
  const live = await createInitiative(s, fields);
  const plain = await createInitiative(s, { ...fields, workspace: "test" });
  const audit = await q.select().from(t.event).orderBy(t.event.id);
  expect(audit.filter(e => e.type === "jasper.write")).toHaveLength(2);
  const { runId, key, releaseId } = first;
  const root = eq(i.key, key);
  const request = eq(a.release_id, releaseId);
  await expect(cleanupSmokeRun(s, "invalid")).rejects.toThrow("UUID");
  await expect(cleanupSmokeRun(s, crypto.randomUUID())).rejects.toThrow("unsafe");

  // Roll back each corruption after checking refusal inside the transaction.
  async function refuse(change: (tx: Store) => Promise<unknown>) {
    await expect(s.txn("corrupt fixture", async tx => {
      await change(tx);
      await expect(cleanupSmokeRun(tx, runId)).rejects.toThrow("unsafe");
      expect(await tx.q.select().from(r).where(eq(r.id, releaseId))).toHaveLength(1);
      throw new Error("reset fixture");
    })).rejects.toThrow("reset fixture");
  }
  await refuse(tx => tx.q.update(i).set({ smoke_run_id: runId }).where(eq(i.key, live.key)));
  await refuse(tx => tx.q.update(i).set({ workspace: "live", seq: 20 }).where(root));
  await refuse(tx => tx.q.update(i).set({ seq: 20 }).where(root));
  await refuse(tx => tx.q.update(i).set({ smoke_run_id: null }).where(root));
  await refuse(tx => tx.q.update(a).set({ requested_by: `person:${spoof}` }).where(request));
  await refuse(tx => tx.q.update(a).set({ problem: "edited" }).where(request));
  await refuse(tx => tx.q.update(a).set({ revision: 2 }).where(request));
  await refuse(tx => tx.q.delete(a).where(request));
  await refuse(tx => tx.q.update(r).set({ stage: 2 }).where(eq(r.id, releaseId)));
  await refuse(tx => openRelease(tx, key));
  await refuse(tx => tx.q.insert(t.needsYou).values({
    ref: key, person_email: "a@example.test", kind: "review", created_at: "today",
  }));

  const failing: Store = {
    ...s, txn: (what, body) => s.txn(what, tx => body({
      ...tx, q: new Proxy(tx.q, {
        get(target, prop) {
          if (prop !== "delete") return Reflect.get(target, prop);
          return (table: typeof a) => {
            if (table !== a) throw new Error("abort after intake deletion");
            return target.delete(table);
          };
        },
      }),
    })),
  };
  await expect(cleanupSmokeRun(failing, runId)).rejects.toThrow("abort after intake deletion");
  expect(await q.select().from(a).where(request)).toHaveLength(1);
  expect(await cleanupSmokeRun(s, runId)).toBe(1);
  expect((await q.select().from(i)).map(x => x.key).sort()).toEqual([second.key, live.key, plain.key].sort());
  expect((await q.select().from(r)).map(x => x.id)).toEqual([second.releaseId]);
  expect((await q.select().from(a)).map(x => x.release_id)).toEqual([second.releaseId]);
  expect(await q.select().from(t.event).orderBy(t.event.id)).toEqual(audit);
  return second;
}

test("cleanup requires exactly one run UUID before opening a store", () => {
  const id = crypto.randomUUID();
  for (const args of [[], ["--run-id"], ["--key", id], ["--run-id", id, id], ["--run-id", "TEST-1"]]) {
    expect(() => cleanupRunId(args)).toThrow();
  }
  expect(cleanupRunId(["--run-id", id])).toBe(id);
});

test("SQLite isolates smoke runs and the local cleanup command uses the configured store", async () => {
  const path = freshDbPath();
  const s = await openStore({ kind: "sqlite", path, create: true });
  try {
    const second = await smokeStory(s);
    const run = (id: string) => Bun.spawnSync([process.execPath, import.meta.dir + "/../../ob-dashboard/smoke/cleanup.ts", "--run-id", id], {
      env: { ...process.env, OMNISLASH_STORE: "sqlite", OMNISLASH_DB: path },
    });
    expect(run("invalid").exitCode).not.toBe(0);
    const result = run(second.runId);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(await s.q.select().from(s.t.initiative)).toHaveLength(2);
  } finally { await s.close(); }
}, spawnBudget(3));
