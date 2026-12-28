import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { ApiClient } from "../../../apps/cli/src/api/client.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { apiSpinoffSteps } from "../../../apps/cli/src/api/spinoff-client.ts";
import { spinoffClaim } from "../../../apps/cli/src/api/handlers.ts";
import { getConfig, setConfig } from "../../../apps/cli/src/config.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { registerProject } from "../../../apps/cli/src/project.ts";
import { addTeam } from "../../../apps/cli/src/team.ts";
import { freshPgDatabase } from "../../../apps/cli/test/pg/harness.ts";
import { claimSpinoffRow, confirmLaunch, enqueueSpinoff, remoteSpinoffSteps, getSpinoffRow, landSpinoff, markSpinoffReady, reclaimSpinoffs, recordSpinoffSpawnFailure, spinoffClaimKey, stampSpinoff } from "../../cli-coord/src/commands/spinoff.ts";
import { acquireLeases, heartbeatLease, liveHold, releaseLease } from "../../cli-coord/src/lease.ts";
import { digest } from "../../cli-coord/src/scope-claim.ts";
import { recordSpinoffCheck } from "../../cli-coord/src/spinoff-check.ts";
import { zeroUsage } from "../../cli-coord/src/spinoff-tokens.ts";

const flag = "scoped_admission_by_repo";

function checkout(root: string) {
  mkdirSync(join(root, ".moon"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, ".moon/workspace.yml"), "projects:\n  app: src\n");
  writeFileSync(join(root, "src/moon.yml"), "{}");
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", "-C", root, ...args]);
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.email=test@example.org", "-c", "user.name=test", "commit", "-m", "fixture");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git("rev-parse", "HEAD");
}

for (const kind of ["sqlite", "postgres"] as const) test(`${kind} independent drains serialize admission and fence stale launches`, async () => {
  const temp = mkdtempSync(join(tmpdir(), "admission-"));
  const root = join(temp, "checkout");
  mkdirSync(root);
  const base = checkout(root);
  const pg = kind === "postgres" ? await freshPgDatabase({ empty: true }) : null;
  const opts = pg ? { kind, connection: pg.options as unknown as Record<string, unknown> } : { kind, path: join(temp, "test.db") };
  const a = await openStore(opts);
  const b = await openStore({ ...opts, migrate: false });
  try {
    for (const client of [a, b]) client.sqlite?.exec("PRAGMA busy_timeout = 5");
    await addTeam(a, { name: "alpha" });
    const project = await registerProject(a, { name: "sample", kind: "side", team: "alpha" });
    const other = await registerProject(a, { name: "other", kind: "side", team: "alpha" });
    const toggle = (value: boolean) => setConfig(a, flag, JSON.stringify({ [project.id]: value }));
    await setConfig(a, flag, JSON.stringify({ [other.id]: false }));
    await expect(setConfig(a, flag, '{"sample":"true"}')).rejects.toThrow("booleans");
    await toggle(true);
    expect(JSON.parse((await getConfig(b, flag))!)[other.id]).toBe(false);
    await setConfig(a, "repo_checkouts", JSON.stringify({ [project.id]: root }));
    async function queue(file: string) {
      const id = await createItem(a, { type: "task", title: file, projectId: project.id });
      const scope = { version: 1, reads: [], writes: [file], deletes: [], moves: [], consumes: [], changes: [], resources: [], generators: [], compatibility: "additive" };
      const sheet = { does: "edit", files: [file], questions: [], scores: { problem: 2, scope: 2, done: 2, design: 2, proof: 2, unknowns: 2, size: 2 }, scope };
      expect((await recordSpinoffCheck(a, id, { architect: sheet, checker: sheet })).verdict).toBe("go");
      return (await enqueueSpinoff(a, { ticketRef: id, repo: "/client/" + id, branch: "branch-" + id, mode: "interactive", brief: file })).row;
    }
    const take = (s: Store, id: number) => spinoffClaim(s, { id, claim_version: 1 });
    const missing = await createItem(a, { type: "task", title: "No declaration", projectId: project.id });
    const unscoped = (await enqueueSpinoff(a, { ticketRef: missing, repo: root, branch: "missing", mode: "interactive", brief: "No declaration" })).row;
    const fallback = (await take(a, unscoped.id)).claimed!;
    expect(await liveHold(b, "repo:" + project.id)).not.toBeNull();
    await stampSpinoff(a, { id: fallback.id, claim_token: fallback.claim_token, outcome: "failed" });
    const x = await queue("src/x");
    const y = await queue("src/x");
    const z = await queue("src/z");
    await expect(a.txn("inject failure after acquisition", async tx => {
      expect((await take(tx, x.id)).claimed).toBeTruthy();
      throw new Error("injected");
    })).rejects.toThrow("injected");
    expect(await liveHold(b, spinoffClaimKey(x.id))).toBeNull();
    expect(await b.q.select().from(b.t.scopeClaim)).toHaveLength(0);
    const race = await Promise.all([take(a, x.id), take(b, y.id)]);
    expect(race.filter(r => r.claimed)).toHaveLength(1);
    const first = race.find(r => r.claimed)!.claimed!;
    const loser = first.id === x.id ? y : x;
    expect(first.claim_base).toBe(base);
    expect(await liveHold(a, spinoffClaimKey(loser.id))).toBeNull();
    expect((await getSpinoffRow(b, loser.id))?.status).toBe("pending");
    const same = await queue("src/x");
    const left = await queue("src/left");
    const right = await queue("src/right");
    if (a.sqlite) {
      // Start a request outside the transaction context while its owner is suspended.
      let entered!: () => void;
      const ready = new Promise<void>(resolve => { entered = resolve; });
      const losing = a.txn("request that rolls back", async tx => {
        await take(tx, left.id);
        entered();
        await Bun.sleep(20);
        throw new Error("rollback");
      }).catch(error => (error as Error).message);
      await ready;
      const survivor = await take(a, right.id);
      expect(await losing).toBe("rollback");
      expect((await getSpinoffRow(b, right.id))?.status).toBe("launching");
      expect(await liveHold(b, spinoffClaimKey(left.id))).toBeNull();
      await stampSpinoff(a, { id: right.id, claim_token: survivor.claimed!.claim_token, outcome: "failed" });
    }
    const sibling = await queue("src/sibling");
    const simultaneous = await Promise.all([take(a, left.id), take(a, sibling.id)]);
    for (const { claimed } of simultaneous) {
      expect(claimed?.claim_token).toBeTruthy();
      expect((await liveHold(b, spinoffClaimKey(claimed!.id)))?.holder).toBe(digest(claimed!.claim_token!));
      expect(await b.q.select().from(b.t.scopeClaim).where(eq(b.t.scopeClaim.row_id, claimed!.id))).toHaveLength(1);
      await stampSpinoff(a, { id: claimed!.id, claim_token: claimed!.claim_token, outcome: "failed" });
    }
    const w = await queue("src/w");
    const disjoint = await Promise.all([take(a, z.id), take(b, w.id)]);
    expect(disjoint.every(r => r.claimed?.claim_token)).toBe(true);
    const token = "disposable-admission-test-bearer-token";
    const api = createObApi({ store: async () => a, token: () => ({ token, path: "/unused", reason: null, message: null }) });
    const http = apiSpinoffSteps(new ApiClient({
      base: "https://test.invalid", token, access: null,
      transport: async ({ url, method, headers, body }) => {
        const response = await api(new Request(url, { method, headers, body: body ?? null }));
        return { status: response.status, body: await response.text() };
      },
    }));
    const remote = kind === "sqlite" ? remoteSpinoffSteps({
      write(argv) {
        const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../../apps/cli/src/index.ts"), ...argv], {
          env: { HOME: temp, PATH: process.env.PATH, OMNISLASH_STORE: "sqlite", OMNISLASH_DB: join(temp, "test.db"), OB_REMOTE: "0" },
        });
        return { ok: result.success, message: result.stderr.toString(), connectionFailed: false, stdout: result.stdout.toString() };
      },
    }) : null;
    for (const steps of remote ? [http, remote] : [http]) {
      const task = await queue("src/remote");
      const result = await steps.claim(task);
      expect(result.remoteError).toBeNull();
      expect(result.claimed?.claim_base).toBe(base);
      expect(await confirmLaunch(steps, { ...result.claimed!, base_sha: base })).toBeNull();
      expect(await steps.stamp({ id: task.id, claim_token: result.claimed!.claim_token, outcome: "failed" })).toBeNull();
    }
    const legacy = await queue("src/legacy");
    expect((await claimSpinoffRow(b, legacy.id)).claimed).toBeNull();
    const outdated = await queue("src/outdated");
    const reserved = (await take(b, outdated.id)).claimed!;
    expect(await confirmLaunch(http, { ...reserved, base_sha: "a".repeat(40) })).toContain("protected");
    expect((await getSpinoffRow(b, outdated.id))?.status).toBe("pending");
    expect(await liveHold(a, spinoffClaimKey(outdated.id))).toBeNull();
    const confirm = { id: first.id, base_sha: base, claim_token: first.claim_token, claim_version: 1 };
    expect((await spinoffClaim(a, confirm)).claimed?.id).toBe(first.id);
    expect((await spinoffClaim(b, confirm)).claimed).toBeNull();
    await expect(stampSpinoff(b, { id: first.id, cancel_attempt: first.launch_attempts!, outcome: "failed" })).rejects.toThrow("launch in progress");
    expect((await getSpinoffRow(b, first.id))?.status).toBe("launching");
    expect(await recordSpinoffSpawnFailure(b, first.branch, "stale worker")).toBeNull();
    await a.q.update(a.t.lease).set({ heartbeat_at: "2000-01-01T00:00:00Z" }).where(eq(a.t.lease.resource, spinoffClaimKey(first.id)));
    expect(await reclaimSpinoffs(b)).toHaveLength(0);
    await stampSpinoff(a, { id: first.id, claim_token: first.claim_token, outcome: "launched", base_sha: base });
    await stampSpinoff(b, { id: first.id, outcome: "launched", session_id: "s" });
    expect((await getSpinoffRow(a, first.id))?.session_id).toBe("s");
    await markSpinoffReady(a, (await getSpinoffRow(a, first.id))!);
    expect((await take(b, loser.id)).claimed).toBeNull();
    await landSpinoff(a, first.id, zeroUsage());
    expect(await b.q.select().from(b.t.scopeClaim).where(eq(b.t.scopeClaim.row_id, first.id))).toHaveLength(0);
    const next = (await take(b, loser.id)).claimed!;
    expect(next.claim_token).toBeTruthy();
    const resource = spinoffClaimKey(next.id);
    await a.q.update(a.t.lease).set({ heartbeat_at: "2000-01-01T00:00:00Z" }).where(eq(a.t.lease.resource, resource));
    expect(await reclaimSpinoffs(a)).toHaveLength(1);
    const retry = (await take(b, next.id)).claimed!;
    expect(retry.claim_token).not.toBe(next.claim_token);
    await expect(stampSpinoff(a, { id: next.id, claim_token: next.claim_token, outcome: "failed" })).rejects.toThrow("stale");
    expect(await heartbeatLease(a, resource, digest(next.claim_token!))).toBe(false);
    expect(await releaseLease(a, resource, digest(next.claim_token!))).toBe(false);
    expect((await liveHold(b, resource))?.holder).toBe(digest(retry.claim_token!));
    await toggle(false);
    expect((await take(a, legacy.id)).claimed).toBeNull();
    for (const row of [retry, ...disjoint.map(r => r.claimed!)]) {
      await stampSpinoff(b, { id: row.id, claim_token: row.claim_token, outcome: "failed" });
    }
    await toggle(true);
    const lost = await queue("src/lost");
    const crashed = (await take(a, lost.id)).claimed!;
    expect(await confirmLaunch(http, { ...crashed, base_sha: base })).toBeNull();
    await toggle(false);
    await a.q.update(a.t.lease).set({ heartbeat_at: "2000-01-01T00:00:00Z" }).where(eq(a.t.lease.resource, spinoffClaimKey(lost.id)));
    expect(await reclaimSpinoffs(b)).toHaveLength(0);
    expect((await take(b, legacy.id)).claimed).toBeNull();
    await expect(stampSpinoff(b, { id: lost.id, outcome: "failed" })).rejects.toThrow("stale");
    await stampSpinoff(b, { id: lost.id, outcome: "failed", cancel_attempt: crashed.launch_attempts!, error: "verified stopped" });
    await expect(stampSpinoff(a, { id: lost.id, claim_token: crashed.claim_token, outcome: "launched", base_sha: base })).rejects.toThrow("stale");
    expect(await liveHold(a, spinoffClaimKey(lost.id))).toBeNull();
    expect(await b.q.select().from(b.t.scopeClaim)).toHaveLength(0);
    await toggle(true);
    const alone = (await take(a, outdated.id)).claimed!;
    expect(await confirmLaunch(http, { ...alone, base_sha: "b".repeat(40) })).toBeNull();
    expect(await liveHold(b, "repo:" + project.id)).not.toBeNull();
    await stampSpinoff(a, { id: alone.id, claim_token: alone.claim_token, outcome: "launched", base_sha: "b".repeat(40) });
    await stampSpinoff(a, { id: alone.id, cancel_attempt: alone.launch_attempts!, outcome: "failed", error: "settled" });
    expect(await b.q.select().from(b.t.scopeClaim)).toHaveLength(0);
    const old = await queue("src/old");
    expect((await claimSpinoffRow(a, old.id)).claimed?.id).toBe(old.id);
    expect((await recordSpinoffSpawnFailure(b, old.branch, "no session"))?.status).toBe("pending");
    expect(await b.q.select().from(b.t.scopeClaim)).toHaveLength(0);
    expect(await liveHold(a, spinoffClaimKey(old.id))).toBeNull();
    await toggle(false);
    await acquireLeases(a, ["repo:" + project.id], "external", 60);
    expect((await take(b, legacy.id)).claimed).toBeNull();
    expect(await liveHold(a, spinoffClaimKey(legacy.id))).toBeNull();
    await releaseLease(a, "repo:" + project.id, "external");
    const exclusive = await take(b, legacy.id);
    expect(exclusive.claimed?.id).toBe(legacy.id);
    expect(exclusive.claimed?.claim_token).toBeUndefined();
    expect(await liveHold(a, "repo:" + project.id)).not.toBeNull();
    await toggle(true);
    expect((await take(a, same.id)).claimed).toBeNull();
    // A build admitted before enablement still protects the repo after releasing its lease.
    await stampSpinoff(a, { id: legacy.id, outcome: "launched" });
    await markSpinoffReady(a, (await getSpinoffRow(a, legacy.id))!);
    expect(await liveHold(b, "repo:" + project.id)).toBeNull();
    expect((await take(b, same.id)).claimed).toBeNull();
    await landSpinoff(a, legacy.id, zeroUsage());
    expect((await take(b, same.id)).claimed?.id).toBe(same.id);
  } finally {
    await a.close();
    await b.close();
    await pg?.drop();
    rmSync(temp, { recursive: true, force: true });
  }
}, 30_000);
