import { Database } from "bun:sqlite";
import { withDeadline } from "../src/deadline.ts";
import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { cleanupRunId } from "../../ob-dashboard/smoke/cleanup.ts";
import { openStore, sqliteStoreFor, type Store } from "../src/db/store.ts";
import { createSigninSession, journeySession, revokeSmokeSession, deleteSigninSession } from "../src/jasper-signin.ts";
import { cleanupSmokeRun, createSmokeRun, journeyFields, journeyRequest, finishJourney } from "../src/jasper-smoke.ts";
import { createInitiative, openRelease } from "../src/releases.ts";
import { freshDbPath, spawnBudget } from "./helpers.ts";

const directory = { employment: async () => "active" as const };
async function signIn(s: Store, sub = "jasper-smoke") {
  return createSigninSession(s, {
    google_sub: sub, email: "jasper-smoke@example.test", name: "Smoke", hd: "example.test",
  }, sub);
}

export async function journeyStory(s: Store) {
  const domain = "example.test";
  const person = { google_sub: "jasper-smoke", email: "jasper-smoke@example.test", name: "Smoke", hd: domain };
  const { token, runId } = journeySession();
  const fields = journeyFields(runId);
  const submit = () => journeyRequest(s, directory, token, domain, fields);
  await createSigninSession(s, { ...person, google_sub: "other" }, token);
  await expect(submit()).rejects.toThrow();
  await deleteSigninSession(s, token);
  await createSigninSession(s, person, token, 0);
  await expect(submit()).rejects.toThrow();
  await deleteSigninSession(s, token);
  await createSigninSession(s, person, token);
  expect(await journeyRequest(s, directory, token, domain)).toEqual(fields);
  await expect(journeyRequest(s, directory, token, "wrong", fields)).rejects.toThrow();
  await expect(journeyRequest(s, directory, token + "x", domain, fields)).rejects.toThrow();
  await expect(journeyRequest(s, directory, token, domain, { ...fields, workspace: "live" })).rejects.toThrow();
  await expect(journeyRequest(s, directory, token, domain, { ...fields, title: "edited" })).rejects.toThrow();
  await expect(journeyRequest(s, { employment: async () => "unknown" }, token, domain, fields)).rejects.toThrow();
  const ordinary = crypto.randomUUID();
  await createSigninSession(s, person, ordinary);
  await expect(journeyRequest(s, directory, ordinary, domain, fields)).rejects.toThrow();
  await deleteSigninSession(s, ordinary);
  const mail = { kind: "review", ref: "TEST-1/R1", to_email: "demo@example.test", created_at: "today" };
  await s.q.insert(s.t.mailOutbox).values(mail);
  await expect(submit()).rejects.toThrow("unsafe");
  expect(await s.q.select().from(s.t.initiative)).toHaveLength(0);
  await s.q.delete(s.t.mailOutbox).where(eq(s.t.mailOutbox.ref, mail.ref));
  await s.q.insert(s.t.mailOutbox).values({ ...mail, ref: "PRJ-1" });
  const saves = await Promise.allSettled([submit(), submit()]);
  expect(saves.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(submit()).rejects.toThrow();
  await deleteSigninSession(s, token);
  expect(await finishJourney(s, runId)).toMatch(/^TEST-\d+$/);
  await expect(submit()).rejects.toThrow();
  expect(await finishJourney(s, runId)).toBeNull();
  expect(await s.q.select().from(s.t.initiative)).toHaveLength(0);
  expect(await s.q.select().from(s.t.signinSession)).toHaveLength(0);
  expect((await s.q.select().from(s.t.mailOutbox)).map(m => m.ref)).toEqual(["PRJ-1"]);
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
  expect(audit.filter(e => e.type === "jasper.write")).toHaveLength(3);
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
  await refuse(tx => tx.q.update(i).set({ title: fields.title }).where(root));
  await refuse(tx => tx.q.update(i).set({ seq: 20 }).where(root));
  await refuse(tx => tx.q.update(i).set({ smoke_run_id: null }).where(root));
  await refuse(tx => tx.q.update(a).set({ requested_by: `person:${spoof}` }).where(request));
  await refuse(tx => tx.q.update(a).set({ problem: "edited" }).where(request));
  await refuse(tx => tx.q.update(a).set({ revision: 2 }).where(request));
  await refuse(tx => tx.q.delete(a).where(request));
  await refuse(tx => tx.q.update(r).set({ stage: 2 }).where(eq(r.id, releaseId)));
  await refuse(tx => openRelease(tx, key));
  await refuse(tx => tx.q.insert(t.mailOutbox).values({
    ref: releaseId, to_email: "demo@example.test", kind: "review", created_at: "today",
  }));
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
    await journeyStory(s);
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

test("SQLite revocation waits for a timed-out form transaction on another handle", async () => {
  const path = freshDbPath();
  const server = await openStore({ kind: "sqlite", path, create: true });
  const runner = sqliteStoreFor(new Database(path, { readwrite: true, create: false }));
  const { runId, token } = journeySession();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const blocked = { async employment() {
    entered.resolve();
    await resume.promise;
    return "active" as const;
  } };
  try {
    await createSigninSession(runner, {
      google_sub: "jasper-smoke", email: "jasper-smoke@example.test", name: "Smoke", hd: "example.test",
    }, token);
    const submit = () => journeyRequest(server, blocked, token, "example.test", journeyFields(runId));
    const save = submit();
    await entered.promise;
    await expect(withDeadline("browser", 10, () => save)).rejects.toThrow("timed out");
    const revoke = revokeSmokeSession(runner, token);
    resume.resolve();
    await revoke;
    await save;
    expect(await finishJourney(runner, runId)).toBe("TEST-1");
    await expect(submit()).rejects.toThrow();
    for (const table of [runner.t.signinSession, runner.t.initiative, runner.t.initiativeRelease, runner.t.releaseIntake])
      expect(await runner.q.select().from(table)).toHaveLength(0);
  } finally {
    resume.resolve();
    await runner.close();
    await server.close();
  }
});
