import { expect, setSystemTime } from "bun:test";
import { eq } from "drizzle-orm";
import { saveScoping } from "../../ob-dashboard/src/server/jasper/scoping-write.ts";
import { planRead } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { writeMeasure } from "../src/measure-definition.ts";
import { writePackV2 } from "../src/pack-v2.ts";
import { listSnapshots, showSnapshot } from "../src/package-snapshot.ts";
import { moveRelease, setReleaseState } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { scopingEdit } from "../src/scoping-guard.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { initiative, key } from "./staff-story.ts";

type Race = <F, E>(releaseId: string, freeze: () => Promise<F>, edit: () => Promise<E>) =>
  Promise<[PromiseSettledResult<F>, PromiseSettledResult<E>]>;

export async function guardStory(s: Store, race: Race = (_, freeze, edit) => Promise.allSettled([freeze(), edit()])) {
  const { id, releaseId, personId, ownerId, directory, freeze } = await preparePackage(s);
  const target = { initiative: key, release: "R1", workspace: "live" } as const;
  const blocked = { editable: false, frozen: true };
  const open = { editable: true, frozen: false };
  const inactive = { editable: false, frozen: false };
  const guard = () => scopingEdit(s, releaseId);
  const save = (title: string, edit?: { id: string; expect: number }) =>
    saveScoping(s, directory, personId, { ...target, kind: "risk", fields: { title }, ...edit });
  const link = async (name: string) => {
    const { id, key: code, revision } = await planRead(s, key + ":" + name);
    return { id, key: code, revision };
  };
  const requirement = await link("F1"), criterion = await link("AC1");
  const pack = (code = "C-1") => writePackV2(s, directory, personId, {
    ...target, key: code, action: "record", expected: null,
    record: {
      text: "Notify applicants", lawfulGround: "Consent", fields: ["Address"], recipients: ["Dispatch"],
      reviewer: "Dispatch lead", staffRule: "not_applicable", evidence: { kind: "plan", requirement, criterion },
    },
  });
  const define = () => writeMeasure(s, directory, { personId }, {
    ...target, revision: 0, action: "define", definition: {
      register: "Orders", countRule: "Once per order", exclusions: [], qualityLimits: ["No duplicates"],
      sample: "All orders", savingsFormula: "Time saved times rate", measures: [{ key: "Time", unit: "min" }],
    },
  });
  const { initiativeRelease: r, event: e } = s.t;
  const [release] = await s.q.select().from(r).where(eq(r.id, releaseId));
  let now = Date.parse(release!.stage_entered_at) + 3600000;
  function tick() {
    now += 60000;
    setSystemTime(new Date(now));
    return new Date(now).toISOString();
  }
  async function refuse(snapshotId: string) {
    tick();
    await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
    tick();
    await refusePlan(s, { directory }, { personId: ownerId }, { releaseId, snapshotId, reason: "Revise risks" });
    expect(await guard()).toEqual(open);
  }

  try {
    const missing = key + "/R2";
    expect(await scopingEdit(s, missing)).toEqual(inactive);
    const before = tick();
    tick();
    expect((await freeze()).id).toBe(id);
    const original = await showSnapshot(s, id);
    expect(await guard()).toEqual(blocked);
    await expect(save("Delay")).rejects.toThrow("Editing requires an active, unfrozen release in Scoping.");
    await expect(pack()).rejects.toThrow("Requires active unfrozen Scoping");
    await expect(define()).rejects.toThrow("Release frozen.");

    const payload = (patch = {}) => JSON.stringify({ release: releaseId, snapshot: id, reason: "Delay", ...patch });
    for (const defect of [
      { actor: "dashboard" }, { actor: "person:0" }, { payload: payload({ snapshot: releaseId + "/S-8" }) },
      { payload: payload({ release: missing }) }, { payload: payload({ reason: " " }) }, { payload: "{" },
      { source: "journal" }, { type: "release.accepted" }, { ts: before },
    ]) {
      const [event] = await s.q.insert(e).values({
        ts: tick(), source: "jasper", type: "release.refused", actor: "person:" + ownerId, payload: payload(), ...defect,
      }).returning({ id: e.id });
      expect(await guard()).toEqual(blocked);
      await s.q.delete(e).where(eq(e.id, event!.id));
    }

    await refuse(id);
    tick();
    const risk = await save("Delay");
    await pack();
    await define();
    tick();
    await setReleaseState(s, releaseId, { from: "active", to: "paused" });
    expect(await guard()).toEqual(blocked);
    tick();
    await setReleaseState(s, releaseId, { from: "paused", to: "active" });
    expect(await guard()).toEqual(open);
    tick();
    await moveRelease(s, releaseId, { fromStage: 3, toStage: 2 });
    tick();
    await moveRelease(s, releaseId, { fromStage: 2, toStage: 3 });
    expect(await guard()).toEqual(blocked);
    await expect(pack("C-2")).rejects.toThrow("Requires active unfrozen Scoping");

    await refuse(id);
    tick();
    await save("Supplier delay", { id: risk.id, expect: 1 });
    const live = await planRead(s, risk.id);
    tick();
    const next = await freeze();
    expect(next.id).toBe(releaseId + "/S-10");
    expect(await guard()).toEqual(blocked);
    expect(await showSnapshot(s, id)).toEqual(original);
    const frozenRisk = async (snapshot: string) =>
      (await showSnapshot(s, snapshot)).items.find(item => item.key === live.key);
    expect(await frozenRisk(next.id)).toMatchObject({ revision: 2, content: { title: "Supplier delay" } });
    await refuse(next.id);

    tick();
    await initiative(s, "PRJ-15", 15);
    const other = "PRJ-15/R1";
    expect(await scopingEdit(s, other)).toEqual(inactive);
    tick();
    await moveRelease(s, other, { fromStage: 1, toStage: 3 });
    expect(await scopingEdit(s, other)).toEqual(open);

    tick();
    const previous = await listSnapshots(s, releaseId);
    const history = () => Promise.all(previous.map(row => showSnapshot(s, row.id)));
    const prior = await history();
    const [snapshot, edit] = await race(releaseId, freeze, () => save("Late delivery", { id: risk.id, expect: 2 }));
    if (snapshot.status === "rejected") throw snapshot.reason;
    expect(await listSnapshots(s, releaseId)).toHaveLength(previous.length + 1);
    expect(await history()).toEqual(prior);
    if (edit.status === "fulfilled") {
      expect(await frozenRisk(snapshot.value.id)).toMatchObject({ revision: 3, content: { title: "Late delivery" } });
    } else {
      expect(String(edit.reason)).toContain("frozen");
      expect(await planRead(s, risk.id)).toEqual(live);
      expect(await frozenRisk(snapshot.value.id)).toMatchObject({ revision: 2, content: { title: "Supplier delay" } });
    }
  } finally {
    setSystemTime();
  }
}
