import { discoveryStory } from "../../../apps/cli/test/discovery-decision-story.ts";
import { reviewStory } from "../../../apps/cli/test/intake-review-story.ts";
import { expect, test } from "bun:test";
import { sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { createSigninSession } from "../../../apps/cli/src/jasper-signin.ts";
import { createRequest, intakeView } from "../../../apps/cli/src/release-intake.ts";
import { openRelease } from "../../../apps/cli/src/releases.ts";
import type { StaffDirectory } from "../../../apps/cli/src/staff.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { testId } from "../../../apps/cli/test/held-input-story.ts";
import { stamps } from "../../../apps/cli/test/jasper-write-story.ts";

export async function intakeStory(s: Store) {
  const { q, t } = s;
  const directory: StaffDirectory = { employment: async () => "active" };
  const suspended: StaffDirectory = { employment: async () => "suspended" };
  const personId = await createSigninSession(s, {
    google_sub: "staff", email: "staff@example.test", name: "Staff", hd: "example.test",
  }, "token");
  const caller = { personId };
  const input = {
    title: "Print labels", business: "Dispatch", problem: "Labels are handwritten",
    whoToday: "Packers use pens", volume: "Daily", success: "Readable labels", safeExample: "Box A",
  };
  const empty = async () => {
    for (const table of [t.initiative, t.initiativeRelease, t.releaseIntake]) expect(await q.select().from(table)).toEqual([]);
    expect(await stamps(s, `person:${personId}`)).toEqual([]);
  };
  await expect(createRequest(s, suspended, caller, input)).rejects.toThrow("active staff");
  for (const [problem, message] of [[" ", "required"], [testId(), "ID number"], ["1234567890", "held for"]] as const) {
    await expect(createRequest(s, directory, caller, { ...input, problem })).rejects.toThrow(message);
    await empty();
  }
  const failing: Store = {
    ...s,
    txn: (what, body) => s.txn(what, tx => body({
      ...tx,
      q: new Proxy(tx.q, {
        get(target, prop) {
          if (prop !== "insert") return Reflect.get(target, prop);
          return (table: typeof t.releaseIntake) => {
            if (table === tx.t.releaseIntake) throw new Error("forced intake failure");
            return target.insert(table);
          };
        },
      }),
    })),
  };
  await expect(createRequest(failing, directory, caller, input)).rejects.toThrow("forced intake failure");
  await empty();
  const key = "PRJ-1";
  const releaseId = "PRJ-1/R1";
  expect(await createRequest(s, directory, caller, input)).toEqual({ key, releaseId });
  expect(await stamps(s, `person:${personId}`)).toEqual(["intake.request"]);
  for (const id of [key, "PRJ-99"]) expect(await intakeView(s, suspended, personId, id)).toEqual({ kind: "denied" });
  expect(await intakeView(s, directory, personId, "PRJ-99")).toEqual({ kind: "missing" });
  const read = async () => {
    const view = await intakeView(s, directory, personId, key, "R1");
    if (view.kind !== "ok") throw new Error(view.kind);
    return view;
  };
  const initial = await read();
  expect(initial.release).toMatchObject({ id: releaseId, stage: 1, state: "active" });
  expect(initial.request).toMatchObject({ revision: 1, requested_by: `person:${personId}`, time_per_item: null });
  expect(initial.checks.map(c => [c.id, c.pass])).toEqual([
    ["sensitive", true], ["overlap", false], ["budget", false], ["discovery", false],
  ]);
  const at = new Date().toISOString();
  await q.insert(t.projectRole).values({ initiative_key: key, email: "lead@example.test", role: "sponsor", assigned_at: at, assigned_by: "CEO" });
  await q.insert(t.popiaItem).values({ initiative: key, release: "R1", pop_id: "purpose", discovery: 1 });
  const passes = async (id: string) => (await read()).checks.find(c => c.id === id)?.pass;
  expect((await read()).sponsor).toBe("lead@example.test");
  expect(await passes("discovery")).toBe(false);
  await q.update(t.projectRole).set({ ended_at: at });
  await q.update(t.popiaItem).set({ decision: "cleared" });
  expect((await read()).sponsor).toBeNull();
  expect(await passes("discovery")).toBe(true);
  await openRelease(s, key);
  expect(await intakeView(s, directory, personId, key)).toMatchObject({ kind: "ok", request: null });
  expect((await read()).request?.release_id).toBe(releaseId);
}

test("SQLite keeps intake and its audited release together", async () => {
  const db = freshDb();
  try {
    await intakeStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});


test("SQLite signs one Intake outcome per request revision", async () => {
  const db = freshDb();
  try {
    await reviewStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});

test("SQLite binds discovery decisions to current scope and independent review", async () => {
  const db = freshDb();
  try {
    await discoveryStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
