import { expect, test } from "bun:test";
import { saveDeadline, type DeadlineInput } from "../../cli/src/check-deadlines.ts";
import { setConfig } from "../../cli/src/config.ts";
import { eq } from "../../cli/src/db/orm.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { freezeSnapshot } from "../../cli/src/package-snapshot.ts";
import { moveRelease, openRelease } from "../../cli/src/releases.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { freshPgStore } from "../../cli/test/pg/store.ts";
import { key } from "../../cli/test/staff-story.ts";
import { deadlinesFor, writeDeadline } from "../src/server/jasper/check-deadlines.ts";
import { releaseOverview } from "../src/server/jasper/release-overview.server.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";

for (const engine of ["sqlite", "postgres"]) {
  test(engine + " authorizes each revision and derives late rows and totals from the same history", async () => {
    const lease = engine === "postgres" ? await freshPgStore() : null;
    const store = lease?.store ?? sqliteStoreFor(freshDb());
    try {
      const { personId, ownerId, directory, doc } = await preparePackage(store);
      await setConfig(store, "jasper_signin_domain", "example.test");
      const pm = { person: { personId, staff: true }, smoke: false };
      const viewer = { ...pm, person: { personId: ownerId, staff: true } };
      const smoke = { ...pm, smoke: true };
      const { id, seq } = await openRelease(store, key);
      const release = "R" + seq;
      const target = { initiative: key, release, workspace: "live", area: "intake" } as const;
      const first = { ...target, check_id: "overlap", expected: 0, due_on: "2024-02-29" };
      const write = (patch: Partial<DeadlineInput>) => writeDeadline(store, pm, { ...first, ...patch });
      const checks = [{ id: "overlap", label: "PM overlap", pass: false, gaps: [] }];
      const read = (area: DeadlineInput["area"], today = "2024-03-01", pass = false) =>
        deadlinesFor(store, pm, { ...target, area }, [{ ...checks[0]!, pass }], today);
      const overview = (session = pm, day = "2024-03-01") =>
        releaseOverview(store, session, key, release, Date.parse(day + "T00:00:00Z"));
      expect((await read("intake"))?.rows.overlap).toEqual({ revision: 0, due_on: null, overdue: false });
      for (const actor of [null, viewer, smoke, { ...pm, person: { personId, staff: false } }])
        expect((await writeDeadline(store, actor, first)).error).toBeTruthy();
      for (const patch of [{ workspace: "test" }, { release: "R99" }, { initiative: "PRJ-999" },
        { check_id: "check-1" }, { check_id: "unknown" }, { check_id: "sponsor" }, { area: "scoping" }, { area: "other" },
        { person_id: ownerId }, { recorded_at: "yesterday" }, { expected: -1 }, { expected: 0.1 },
        { expected: Number.MAX_SAFE_INTEGER + 1 }, { due_on: null }, { due_on: "2023-02-29" },
        { due_on: "1900-02-29" }, { due_on: "2024-04-31" }, { due_on: "2024-2-9" }, { due_on: "" }])
        expect((await write(patch as Partial<DeadlineInput>)).error).toBeTruthy();
      let employed = true;
      await expect(saveDeadline(store, () => ({ employment: async () => {
        if (!employed) return "suspended";
        employed = false;
        return "active";
      } }), personId, first)).rejects.toThrow();
      expect(await store.q.select().from(store.t.checkDeadline)).toHaveLength(0);
      // Historical sponsor dates stay in the audit trail but never contribute to totals.
      await store.q.insert(store.t.checkDeadline).values({ release_id: id, area: "intake", check_id: "sponsor",
        revision: 1, due_on: "2000-01-01", person_id: personId, recorded_at: new Date().toISOString() });
      const before = await overview();
      const results = await Promise.all([write({}), write({})]);
      expect(results.filter(result => !result.error)).toHaveLength(1);
      expect(results.find(result => result.error)?.error).toContain("Reload");
      expect((await write({ expected: 1 })).error).toContain("already saved");
      expect((await write({ expected: 1, due_on: "2000-02-29" })).error).toBeNull();
      expect((await write({ expected: 2, due_on: null })).error).toBeNull();
      expect((await write({ expected: 2 })).error).toContain("Reload");
      expect((await read("intake"))?.rows.overlap).toEqual({ revision: 3, due_on: null, overdue: false });
      expect((await write({ expected: 3 })).error).toBeNull();
      expect((await deadlinesFor(store, pm, { ...target, release: "R1" }, checks))?.rows.overlap?.revision).toBe(0);
      expect(await deadlinesFor(store, pm, { ...target, workspace: "test" }, checks)).toBeNull();
      for (const day of ["2024-02-28", "2024-02-29", "2024-03-01"]) {
        const overdue = day === "2024-03-01";
        expect((await read("intake", day))?.rows.overlap?.overdue).toBe(overdue);
        expect(await overview(pm, day)).toMatchObject({ overview: { overdue: Number(overdue) } });
      }
      expect((await read("intake", "2024-03-01", true))?.rows.overlap).toMatchObject({ overdue: false, due_on: first.due_on });
      if (before.kind !== "ok") throw new Error("Missing release");
      expect(await overview()).toMatchObject({ overview: { ...before.overview, overdue: 1 } });
      await moveRelease(store, id, { fromStage: 1, toStage: 3 });
      expect((await write({ expected: 4, due_on: null })).error).toBeTruthy();
      const scope = () => loadScoping(store, key, release, personId);
      const baseline = await scope();
      expect((await write({ area: "scoping", check_id: "budget" })).error).toBeTruthy();
      expect((await write({ area: "scoping", due_on: "2024-02-28" })).error).toBeNull();
      expect((await scope())?.checks).toEqual(baseline?.checks);
      expect((await read("scoping"))?.rows.overlap).toEqual({ revision: 1, due_on: "2024-02-28", overdue: true });
      expect((await read("intake"))?.rows.overlap?.revision).toBe(4);
      expect(await overview(viewer)).toMatchObject({ overview: { overdue: 2 } });
      expect(await overview(smoke)).toMatchObject({ overview: { overdue: null } });
      for (const area of ["intake", "scoping"] as const)
        expect(await deadlinesFor(store, smoke, { ...target, area }, checks)).toBeNull();
      const history = await store.q.select().from(store.t.checkDeadline);
      expect(history).toHaveLength(6);
      expect(history.every(row => row.person_id === personId && row.recorded_at.endsWith("Z"))).toBe(true);
      const person = store.t.signinPerson;
      await store.q.update(person).set({ google_sub: "jasper-smoke" }).where(eq(person.id, personId));
      const clear = () => write({ area: "scoping", expected: 1, due_on: null });
      expect((await clear()).error).toBeTruthy();
      expect(await read("scoping")).toBeNull();
      await store.q.update(person).set({ google_sub: "manager@example.test" }).where(eq(person.id, personId));
      const project = store.t.initiative;
      await store.q.update(project).set({ smoke_run_id: "synthetic" }).where(eq(project.key, key));
      expect((await clear()).error).toBeTruthy();
      expect(await read("intake")).toBeNull();
      expect(await read("scoping")).toBeNull();
      expect(await overview()).toMatchObject({ overview: { overdue: null } });
      await store.q.update(project).set({ smoke_run_id: null }).where(eq(project.key, key));
      await freezeSnapshot(store, { directory }, { personId }, { releaseId: id, doc, docVersion: 9 });
      expect((await read("scoping"))?.editable).toBe(false);
      expect((await clear()).error).toBeTruthy();
    } finally {
      await lease?.release();
    }
  }, 30000);
}
