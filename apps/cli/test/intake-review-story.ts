import { expect } from "bun:test";
import { eq, sql } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest, intakeView, saveRequest } from "../src/release-intake.ts";
import { reviewIntake, type ReviewAction } from "../src/intake-review.ts";
import { purgeHold } from "../src/held-input.ts";
import { testId } from "./held-input-story.ts";
import { appointGrant, assignProjectRole, endProjectRole } from "../src/staff.ts";
import { stamps } from "./jasper-write-story.ts";

export async function reviewStory(s: Store) {
  const { q, t } = s;
  const directory = { employment: async () => "active" as const };
  const login = async (name: string, subject = name) => ({ personId: await createSigninSession(s, {
    google_sub: subject, email: name + "@example.test", name, hd: "example.test",
  }, subject) });
  const sponsor = await login("lead"), pm = await login("manager"), requester = await login("staff");
  const fields = { title: "Labels", business: "Shipping", problem: "Slow", volume: "Daily",
    whoToday: "Packers", success: "Faster", safeExample: "Box" };
  const { key, releaseId } = await createRequest(s, directory, requester, fields);
  const scope = { initiative: key, release: "R1", workspace: "live", revision: 1 } as const;
  const run = (action: ReviewAction, caller = sponsor, revision = 1, store = s) =>
    reviewIntake(store, directory, caller, { ...scope, revision, action });
  const start = { type: "start_discovery" } as const;
  const back = { type: "send_back", reason: "Clarify volume" } as const;
  const budget = { type: "budget", value: "Two days" } as const;
  const check = { type: "check", checkedOn: "2026-12-01", dueOn: "2026-12-15" } as const;
  const at = new Date().toISOString();
  await expect(run(start)).rejects.toThrow("Decision role required");
  await q.insert(t.staffRole).values({ role: "pm", email: "manager@example.test", set_by: "CEO", set_at: at });
  for (const [role, email] of [["pm", "manager"], ["sponsor", "lead"]] as const)
    await q.insert(t.projectRole).values({ initiative_key: key, role, email: email + "@example.test", assigned_by: "CEO", assigned_at: at });
  for (const type of ["send_back", "reject"] as const)
    await expect(run({ type, reason: "  " })).rejects.toThrow("reason");
  await expect(run(back, pm)).rejects.toThrow("Decision role required");
  await expect(run(budget, pm)).rejects.toThrow("Write owner required");
  await expect(run(check)).rejects.toThrow("Write owner required");
  await expect(run({ type: "budget", value: " " })).rejects.toThrow("Invalid budget");
  await expect(reviewIntake(s, directory, sponsor, { ...scope, workspace: "test", action: back })).rejects.toThrow("Invalid Intake release");
  await expect(run(back, await login("lead", "jasper-smoke"))).rejects.toThrow("Invalid session");
  // Change the database after initial authorization but before the write transaction begins.
  const racing = (change: () => Promise<unknown>): Store => ({
    ...s, async txn(name, body) {
      if (name === "overlap.check") await change();
      return s.txn(name, body);
    },
  });
  for (const [change, restore, message] of [
    [() => q.update(t.staffRole).set({ ended_at: at }), () => q.update(t.staffRole).set({ ended_at: null }), "Current assignment"],
    [() => q.update(t.initiativeRelease).set({ stage: 2 }), () => q.update(t.initiativeRelease).set({ stage: 1 }), "Active Intake"],
    [() => q.update(t.releaseIntake).set({ revision: 2 }), () => q.update(t.releaseIntake).set({ revision: 1 }), "revision"],
  ] as const) {
    await expect(run(check, pm, 1, racing(change))).rejects.toThrow(message);
    await restore();
  }
  expect(await q.select().from(t.overlapCheck)).toEqual([]);
  expect(await stamps(s, "person:" + pm.personId)).toEqual([]);
  await run(back);
  await expect(run(back)).rejects.toThrow("Already signed");
  await saveRequest(s, directory, requester, { ...scope, fields: { ...fields, volume: "Ten daily" } });
  await expect(run(start)).rejects.toThrow("revision");
  await q.insert(t.popiaItem).values({ initiative: key, release: "R1", pop_id: "purpose", discovery: 1, decision: "cleared" });
  await expect(run(start, sponsor, 2)).rejects.toThrow("budget");
  await run(budget, sponsor, 2);
  await expect(run(start, sponsor, 2)).rejects.toThrow("overlap");
  await run(check, pm, 2);
  await run({ ...check, checkedOn: "2026-12-09" }, pm, 2);
  const second = await createRequest(s, directory, requester, fields);
  const [latest] = await q.select().from(t.overlapCheck).where(eq(t.overlapCheck.checked_on, "2026-12-09"));
  await run({ type: "match", checkId: latest!.id, kind: "project", target: second.key, note: "Labels", recordedOn: check.dueOn }, pm, 2);
  expect(await intakeView(s, directory, pm.personId, key)).toMatchObject({ overlap: { checked_on: "2026-12-09" } });
  await q.delete(t.intakeBudget);
  await expect(run(start, sponsor, 2)).rejects.toThrow("budget");
  await run(budget, sponsor, 2);
  await q.update(t.popiaItem).set({ decision: null });
  await expect(run(start, sponsor, 2)).rejects.toThrow("POPIA");
  await q.update(t.popiaItem).set({ decision: "cleared" });
  await q.update(t.projectRole).set({ ended_at: at }).where(eq(t.projectRole.role, "sponsor"));
  await expect(run(start, sponsor, 2)).rejects.toThrow("role");
  await q.update(t.projectRole).set({ ended_at: null });
  await expect(run({ type: "reject", reason: testId() }, sponsor, 2)).rejects.toThrow("ID number");
  await expect(run({ type: "budget", value: "1234567890" }, sponsor, 2)).rejects.toThrow("held");
  const [hold] = await q.select().from(t.heldInput);
  expect(hold?.target).toBe("intake:" + releaseId + ":other");
  for (const action of [start, back, { type: "reject", reason: "Duplicate" }] as const)
    await expect(run(action, sponsor, 2)).rejects.toThrow("hold");
  await purgeHold(s, hold!.id, { by: "Officer", session: true, roles: ["io"] });
  const failing: Store = {
    ...s, txn: (name, body) => s.txn(name, tx => body({ ...tx, q: new Proxy(tx.q, {
      get(target, prop) {
        if (prop !== "insert") return Reflect.get(target, prop);
        return (table: typeof t.event) => {
          if (table === t.event) throw new Error("audit unavailable");
          return target.insert(table);
        };
      },
    }) })),
  };
  await expect(run(start, sponsor, 2, failing)).rejects.toThrow("audit unavailable");
  expect(await q.select().from(t.intakeDecision)).toHaveLength(1);
  expect((await q.select().from(t.initiativeRelease).where(eq(t.initiativeRelease.id, releaseId)))[0]?.stage).toBe(1);
  const results = await Promise.allSettled([run(start, sponsor, 2), run(start, sponsor, 2)]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const by = "person:" + sponsor.personId;
  const history = await q.select().from(t.intakeDecision).orderBy(t.intakeDecision.revision);
  expect(history).toEqual([back, start].map((action, i) => ({
    release_id: releaseId, revision: i + 1, outcome: action.type, reason: i ? null : back.reason,
    signed_by: by, signed_at: expect.any(String),
  })));
  expect(await stamps(s, by)).toEqual(["intake.send_back", "intake.budget", "intake.budget", "intake.start_discovery"]);
  const release = async (id: string) => (await q.select().from(t.initiativeRelease).where(eq(t.initiativeRelease.id, id)))[0];
  expect(await release(releaseId)).toMatchObject({ stage: 2, state: "active", stage_entered_at: history[1]!.signed_at });
  await q.insert(t.projectRole).values({ initiative_key: second.key, role: "sponsor", email: "lead@example.test", assigned_by: "CEO", assigned_at: at });
  const third = await createRequest(s, directory, requester, { ...fields, workspace: "test" });
  const submit = (action: ReviewAction, caller = pm, store = s) =>
    reviewIntake(store, directory, caller, { ...scope, workspace: "test", initiative: third.key, action });
  await expect(submit(budget)).rejects.toThrow("Write owner");
  await expect(submit(start)).rejects.toThrow("Decision role");
  const ceo = "chief@example.test", manager = "manager@example.test";
  await q.insert(t.staffRole).values({ role: "ceo", email: ceo, set_by: ceo, set_at: at });
  await assignProjectRole(s, directory, ceo, third.key, "pm", manager);
  const grant = { kind: "deputy", releaseId: third.releaseId, role: "pm", grantee: "staff@example.test",
    endsAt: new Date(Date.now() + 86400000).toISOString() } as const;
  for (const decision of ["discovery_budget", "start_discovery"] as const)
    await expect(appointGrant(s, directory, manager, { ...grant, decisions: [decision] })).rejects.toThrow("cannot delegate");
  await appointGrant(s, directory, manager, { ...grant, decisions: ["record_overlap"] as const });
  await expect(submit(start, requester)).rejects.toThrow("Decision role");
  await expect(submit(budget, requester)).rejects.toThrow("Write owner");
  for (const action of [back, { type: "reject", reason: "Duplicate" }] as const)
    await expect(submit(action)).rejects.toThrow("Decision role");
  const race = (change: () => Promise<unknown>): Store => ({
    ...s, async txn(name, body) {
      await change();
      return s.txn(name, body);
    },
  });
  await expect(submit(budget, pm, race(() => endProjectRole(s, directory, ceo, third.key, "pm")))).rejects.toThrow("Current assignment");
  await assignProjectRole(s, directory, ceo, third.key, "pm", manager);
  const appoint = (store = s) => assignProjectRole(store, directory, ceo, third.key, "sponsor", "lead@example.test");
  const remove = () => endProjectRole(s, directory, ceo, third.key, "sponsor");
  if (s.kind === "postgres") {
    // The PM sees an empty sponsor set at preflight while the CEO's first
    // assignment is still uncommitted. Commit it as the PM transaction opens.
    const opened = Promise.withResolvers<void>();
    const attempt = await s.txn("competing sponsor", async tx => {
      await appoint(tx);
      const concurrent: Store = {
        ...s, txn: (name, body) => s.txn(name, review => {
          opened.resolve();
          return body(review);
        }),
      };
      const result = submit(budget, pm, concurrent);
      await Promise.race([opened.promise, result]);
      return { result };
    });
    await expect(attempt.result).rejects.toThrow("Current assignment");
  } else await expect(submit(budget, pm, race(appoint))).rejects.toThrow("Current assignment");
  await expect(submit(start)).rejects.toThrow("Decision role");
  await remove();
  await expect(reviewIntake(s, directory, pm, { ...scope, workspace: "test", initiative: third.key,
    revision: 2, action: budget })).rejects.toThrow("revision");
  await expect(submit(start)).rejects.toThrow("budget");
  // A separate connection must not be able to acquire the assignment lock
  // while the write revalidates employment, even with no current sponsor row.
  if (s.kind === "postgres") {
    let lookups = 0;
    await reviewIntake(s, { async employment() {
      if (++lookups === 2) {
        const [probe] = await q.select({ free: sql<boolean>`pg_try_advisory_xact_lock(hashtext('staff'))` })
          .from(t.signinPerson).limit(1);
        expect(probe?.free).toBe(false);
      }
      return "active";
    } }, pm, { ...scope, workspace: "test", initiative: third.key, action: budget });
    expect(lookups).toBe(2);
  } else await submit(budget);
  await expect(submit(start)).rejects.toThrow("overlap");
  await submit(check);
  await expect(submit(start)).rejects.toThrow("POPIA");
  await q.insert(t.popiaItem).values({ initiative: third.key, release: "R1", pop_id: "purpose", discovery: 1, decision: "cleared" });
  await expect(submit(start, pm, race(appoint))).rejects.toThrow("Current assignment");
  await remove();
  await submit(start);
  await expect(submit(start)).rejects.toThrow("Active Intake");
  const identity = "person:" + pm.personId;
  expect(await release(third.releaseId)).toMatchObject({ stage: 2 });
  expect(await q.select().from(t.intakeBudget).where(eq(t.intakeBudget.release_id, third.releaseId)))
    .toMatchObject([{ recorded_by: identity }]);
  expect(await q.select().from(t.intakeDecision).where(eq(t.intakeDecision.release_id, third.releaseId)))
    .toMatchObject([{ signed_by: identity, outcome: "start_discovery" }]);
  const events = await q.select().from(t.event).where(eq(t.event.type, "jasper.write")).orderBy(t.event.id);
  const audited = events.map(e => ({ actor: e.actor, ...JSON.parse(e.payload!) }))
    .filter(e => e.target === "intake:" + third.releaseId && e.write.startsWith("intake."));
  expect(audited).toMatchObject(["intake.budget", "intake.start_discovery"].map(write =>
    ({ write, actor: identity, accountable: manager, person_id: pm.personId })));
  const reject = (reason: string) => reviewIntake(s, directory, sponsor, { ...scope, initiative: second.key, action: { type: "reject", reason } });
  await reject("Duplicate");
  expect(await release(second.releaseId)).toMatchObject({ state: "closed", close_reason: "Duplicate", stage: 1 });
  await expect(reject("Replay")).rejects.toThrow("Active Intake");
}
