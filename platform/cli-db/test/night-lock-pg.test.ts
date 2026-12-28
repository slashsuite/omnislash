// The good-night lock on Postgres: migration 0009_night_lock applies, and start, read and end behave as on SQLite.
// Real local cluster over a unix socket (the ob 325 harness), no network, no live DB.
import { expect, test } from "bun:test";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import { queryItems } from "../../../apps/cli/src/items.ts";
import { endNight, readNightLock, startNight } from "../../../apps/cli/src/night.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { AppError } from "../../../apps/cli/src/errors.ts";
import { registerTestProject } from "../../../apps/cli/test/helpers.ts";

test("night_lock start, read, move later, refuse earlier and end with a decision on postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    const now = new Date();
    const at = (h: number) => new Date(now.getTime() + h * 3_600_000).toISOString();
    expect(await readNightLock(store, now)).toEqual({ lock: null, recorded: false });

    const started = await startNight(store, { until: at(6), host: "laptop", now });
    expect(started).toMatchObject({ lock: { user: "owner", until: at(6), started_host: "laptop" }, replaced_until: null });
    expect((await readNightLock(store, now)).lock).toMatchObject({ until: at(6), started_host: "laptop" });

    const moved = await startNight(store, { until: at(8), host: "server", now });
    expect(moved).toMatchObject({ lock: { until: at(8), started_host: "laptop" }, replaced_until: at(6) });
    await expect(startNight(store, { until: at(2), host: "server", now })).rejects.toBeInstanceOf(AppError);
    expect((await readNightLock(store, now)).lock?.until).toBe(at(8));

    await expect(endNight(store, { why: null, project: "pgp", now })).rejects.toBeInstanceOf(AppError);
    await registerTestProject(store, { name: "pgp", kind: "side" });
    expect(await endNight(store, { why: "prod is down", project: "pgp", now })).toMatchObject({ ended: true, lock_was: { until: at(8) } });
    expect(await readNightLock(store, now)).toEqual({ lock: null, recorded: true });
    expect(await queryItems(store, { type: "decision" })).toHaveLength(1);
    expect(await endNight(store, { why: "again", project: "pgp", now })).toEqual({ ended: false, lock_was: null });
  } finally {
    await store.close?.();
    await lease.release();
  }
}, 60_000);
