import { readScopingConditions, saveScopingConditions } from "../src/scoping-conditions.ts";
import { packV2 } from "../src/pack-v2.ts";
import { addOverlapCheck } from "../src/overlap.ts";
import { readScopingOverlap, saveScopingOverlap } from "../src/scoping-overlap.ts";
import { saveScoping } from "../../ob-dashboard/src/server/jasper/scoping-write.ts";
import { planAdd, planRead, planSet } from "../src/commands/plan.ts";
import { createItem, editItem } from "../src/items.ts";
import { registerTestProject } from "./helpers.ts";
import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { freezeChecks } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "../src/db/store.ts";
import { jasperFacts } from "../src/release-facts.ts";
import { setReleaseState } from "../src/releases.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { readScopingPlans, saveScopingPlan } from "../src/scoping-plans.ts";
import { readProductPrivacy, saveProductPrivacy } from "../src/scoping-privacy.ts";
import { readScopingCost, saveScopingCost } from "../src/scoping-cost.ts";
import { steeringList } from "../src/steering.ts";
import { endProjectRole, endCompanyRole, setCompanyRole, appointGrant, assignProjectRole, bootstrapCeo, revokeGrant, type StaffDirectory } from "../src/staff.ts";
import { at, ceo, initiative, key, sponsor } from "./staff-story.ts";

export async function linkNotice(s: Store, releaseId: string, document: string, version: number, name = "notice", claim = "C-1") {
  const record = {
    text: "Notify applicants", lawfulGround: "Consent", fields: ["Address"], recipients: ["Dispatch"],
    reviewer: "Dispatch lead", staffRule: "not_applicable",
    evidence: { kind: "document", designated: true, document, version,
      condition: { key: name, step: 1, document, version, check: "exists_before_real_access" } },
  };
  await s.q.insert(s.t.packRevision).values({ id: crypto.randomUUID(), release_id: releaseId, key: claim,
    revision: version, record: JSON.stringify(record), author: sponsor, at });
}

export async function scopingPlansStory(s: Store) {
  const business = "head@example.test", owner = "operator@example.test";
  const fallback = { action: "Use paper", level: "Branch", afterStepThree: "Reconcile", owner };
  const incident = {
    responsibleParty: "Branch", io: "Officer", deputyIo: "Deputy", operator: "Clerk",
    contain: "Disconnect", preserveEvidence: "Keep logs", routeToIo: "Call officer", noticeDecision: "Assess impact",
  };
  let suspended = false;
  const directory: StaffDirectory = {
    employment: async email => suspended && email === owner ? "suspended" :
      email.endsWith("@example.test") ? "active" : "unknown",
  };
  const releaseId = key + "/R1", other = key + "/R2", smoke = "TEST/R1";
  await initiative(s, key, 14);
  await s.q.insert(s.t.initiativeRelease).values({
    id: other, initiative_key: key, seq: 2, stage: 1, state: "active", opened_at: at, stage_entered_at: at,
  });
  await initiative(s, "TEST", 15);
  const t = s.t.initiative;
  await s.q.update(t).set({ workspace: "test", smoke_run_id: "synthetic" }).where(eq(t.key, "TEST"));
  await bootstrapCeo(s, directory, ceo);
  await assignProjectRole(s, directory, ceo, key, "sponsor", sponsor);
  await assignProjectRole(s, directory, sponsor, key, "business_owner", business);

  const insert = (kind: "fallback" | "incident" | "cost" | "product_privacy" | "condition", revision: number, value: unknown, id = releaseId, name = "plan") =>
    s.q.insert(s.t.scopingRecord).values({
      release_id: id, kind, key: name, revision, record: typeof value === "string" ? value : JSON.stringify(value),
      recorded_at: at, recorded_by: sponsor,
    });
  const base = jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] });
  const others = freezeChecks(base).filter(c => c.id !== "check-9");
  expect(others).toHaveLength(12);
  async function check(fallbackRevision: number, incidentRevision: number, hasFallback: boolean, hasIncident: boolean) {
    const result = await readScopingPlans(s, releaseId, directory);
    expect(result).toStrictEqual({
      fallbackRevision, incidentRevision, fallback: hasFallback ? fallback : null, incident: hasIncident ? incident : null,
      facts: {
        ...(hasFallback && { fallback: "Use paper", fallbackOwner: owner }),
        ...(hasIncident && { incidentPlan: "Disconnect" }),
      },
    });
    const checks = freezeChecks({ ...base, ...result.facts });
    expect(checks.find(c => c.id === "check-9")?.pass).toBe(hasFallback && hasIncident);
    expect(checks.filter(c => c.id !== "check-9")).toEqual(others);
  }

  await insert("fallback", 90, fallback, other);
  await insert("incident", 91, { ...incident, contain: "Test only" }, smoke);
  await insert("incident", 99, incident, releaseId, "draft");
  await check(0, 0, false, false);
  const pm = "manager@example.test";
  const signIn = (email: string) =>
    createSigninSession(s, { google_sub: email, email, name: email, hd: "example.test" }, email);
  const personId = await signIn(pm), businessId = await signIn(business);
  await setCompanyRole(s, directory, ceo, "pm", pm, at);
  await assignProjectRole(s, directory, sponsor, key, "pm", pm, at);
  const target = { initiative: key, release: "R1", workspace: "live", expected: 0 };
  const draft = { ...target, kind: "fallback", plan: fallback };
  const response = { ...target, kind: "incident", plan: incident };
  const save = (input: unknown, who = personId) => saveScopingPlan(s, directory, who, input);
  const rows = () => s.q.select().from(s.t.scopingRecord);
  async function reject(input: unknown, message?: string, who = personId) {
    const before = await rows();
    await expect(save(input, who)).rejects.toThrow(message);
    expect(await rows()).toEqual(before);
  }
  await reject(response, "Scoping");
  const r = s.t.initiativeRelease;
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, releaseId));
  await reject(draft, "owner");
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, other));
  const privacy = () => readProductPrivacy(s, releaseId);
  const initialPrivacy = await privacy();
  expect(initialPrivacy).toMatchObject({ revision: 0, answer: null });
  const privacyInput = { initiative: key, release: "R1", workspace: "live", version: initialPrivacy.version, answer: "yes" };
  const record = (patch = {}, who = personId) => saveProductPrivacy(s, directory, who, { ...privacyInput, ...patch });
  await expect(record({}, businessId)).rejects.toThrow("Assigned PM");
  await s.q.insert(s.t.heldInput).values({ id: "privacy", target: releaseId + "/product:other", kind: "text",
    state: "held", held_by: pm, held_at: at, expires_at: "2099-01-01T00:00:00.000Z" });
  await expect(record()).rejects.toThrow("held");
  await s.q.delete(s.t.heldInput).where(eq(s.t.heldInput.id, "privacy"));
  await expect(record({ workspace: "test" })).rejects.toThrow("Scoping");
  for (const patch of [{ answer: true }, { answer: "Yes" }, { answer: null }, { extra: true }, { version: "" }])
    await expect(record(patch)).rejects.toThrow("Invalid");
  await expect(record({ version: (await readProductPrivacy(s, other)).version })).rejects.toThrow("Stale");
  const wrong = Buffer.from(JSON.stringify({ action: "cost", releaseId, revision: 0 })).toString("base64url");
  await expect(record({ version: wrong })).rejects.toThrow("Stale");
  await s.q.update(r).set({ state: "paused" }).where(eq(r.id, releaseId));
  await expect(record()).rejects.toThrow("Scoping");
  await s.q.update(r).set({ state: "active" }).where(eq(r.id, releaseId));
  const privacyRace = await Promise.allSettled([record(), record({ answer: "no" })]);
  expect(privacyRace.filter(x => x.status === "fulfilled")).toHaveLength(1);
  expect(String(privacyRace.find(x => x.status === "rejected")?.reason)).toContain("Stale");
  const history = async () => (await rows()).filter(x => x.kind === "product_privacy");
  const original = await history();
  expect(original).toMatchObject([{ key: "product", revision: 1, recorded_by: "person:" + personId }]);
  expect(Date.parse(original[0]!.recorded_at)).toBeFinite();
  expect((await readProductPrivacy(s, other)).revision).toBe(0);
  await record({ version: (await privacy()).version, answer: "unsure" });
  expect(await history()).toContainEqual(original[0]!);
  await insert("product_privacy", 3, { answer: "yes", extra: true }, releaseId, "product");
  expect(await privacy()).toMatchObject({ revision: 3, answer: null });
  await insert("product_privacy", 4, "{", releaseId, "product");
  expect(await privacy()).toMatchObject({ revision: 4, answer: null });
  const privacyRepair = { version: (await privacy()).version };
  const grant = { kind: "fallback_owner", releaseId, grantee: owner } as const;
  await expect(appointGrant(s, directory, sponsor, grant)).rejects.toThrow("Only the business owner");
  const appointment = await appointGrant(s, directory, business, grant);
  await reject(response, "owner", businessId);
  await reject({ ...draft, release: "R2", expected: 90, plan: { ...fallback, action: "Switch" } }, "owner");
  for (const patch of [
    { workspace: "test" }, { workspace: "other" }, { initiative: "PRJ-15" },
    { release: "R1 " }, { kind: "unknown" }, { expected: -1 }, { expected: 0.5 }, { expected: "0" },
    { recorded_at: at }, { personId }, { plan: fallback }, { plan: { ...incident, io: " Officer" } },
    { plan: { ...incident, extra: undefined } },
  ]) await reject({ ...response, ...patch });
  await reject({ ...draft, plan: { ...fallback, owner: owner.toUpperCase() } });
  const p = s.t.signinPerson;
  await s.q.update(p).set({ google_sub: "jasper-smoke" }).where(eq(p.id, personId));
  await expect(record(privacyRepair)).rejects.toThrow("Scoping");
  await reject(response, "Scoping");
  await s.q.update(p).set({ google_sub: pm }).where(eq(p.id, personId));
  await s.q.update(t).set({ smoke_run_id: "isolated" }).where(eq(t.key, key));
  await expect(record(privacyRepair)).rejects.toThrow("Scoping");
  await reject(response, "Scoping");
  await s.q.update(t).set({ smoke_run_id: null }).where(eq(t.key, key));
  const sensitive = { ...response, plan: { ...incident, noticeDecision: "1234567890" } };
  await reject(sensitive, "held");
  expect(await s.q.select().from(s.t.heldInput)).toMatchObject([{ target: releaseId + "/incident:other" }]);
  expect(await save(draft)).toEqual({ revision: 1 });
  const first = (await rows()).find(row => row.release_id === releaseId && row.kind === "fallback")!;
  expect(first.recorded_by).toBe("person:" + personId);
  expect(new Date(first.recorded_at).toISOString()).toBe(first.recorded_at);
  await check(1, 0, true, false);
  await reject(draft, "Stale");
  await reject({ ...draft, expected: 1, plan: Object.fromEntries(Object.entries(fallback).reverse()) }, "Duplicate");
  await insert("incident", 1, "{");
  await reject(response, "Stale");
  const repair = { ...response, expected: 1 };
  const results = await Promise.allSettled([save(repair), save(repair)]);
  expect(results.filter(x => x.status === "fulfilled")).toEqual([{ status: "fulfilled", value: { revision: 2 } }]);
  expect((await rows()).filter(row => row.release_id === releaseId && row.key === "plan")).toHaveLength(3);
  await reject({ ...response, expected: 2 }, "Duplicate");
  await check(1, 2, true, true);
  expect((await readScopingPlans(s, other, directory)).fallback).toBeNull();
  expect((await readScopingPlans(s, smoke, directory)).facts).toStrictEqual({ incidentPlan: "Test only" });
  const edit = { ...draft, expected: 1, plan: { ...fallback, level: "Regional" } };
  suspended = true;
  await reject(edit, "owner");
  await check(1, 2, false, true);
  suspended = false;

  let f = 1, i = 2;
  for (const bad of [
    { ...fallback, owner: owner.toUpperCase() }, { ...fallback, owner: " " + owner },
    { ...fallback, owner: "invalid" }, { ...fallback, level: " " }, { ...fallback, action: "Use paper " },
    { ...fallback, afterStepThree: null }, { ...fallback, extra: true }, [], "{",
  ]) {
    await insert("fallback", ++f, bad);
    await check(f, i, false, true);
  }
  expect(await save({ ...draft, expected: f })).toEqual({ revision: ++f });
  await check(f, i, true, true);
  for (const bad of [
    { ...incident, io: "" }, { ...incident, deputyIo: " Deputy" }, { ...incident, operator: 1 },
    { ...incident, noticeDecision: undefined }, { ...incident, extra: true }, null, "{",
  ]) {
    await insert("incident", ++i, bad);
    await check(f, i, true, false);
  }
  await insert("incident", ++i, incident);
  await check(f, i, true, true);
  const broken = { ...s, get q(): Store["q"] { throw new Error("storage unavailable"); } };
  await expect(readScopingPlans(broken, releaseId, directory)).rejects.toThrow("storage unavailable");
  await revokeGrant(s, directory, business, appointment.id, "Rotate");
  await check(f, i, false, true);
  await reject({ ...edit, expected: f }, "owner");
  const update = { ...response, expected: i, plan: { ...incident, contain: "Isolate" } };
  const snapshot = { id: "freeze", release_id: releaseId, n: 1, doc_item_id: "doc", doc_version: 1,
    frozen_by: pm, person_id: personId, frozen_at: at };
  const architect = "architect@example.test";
  const architectId = await signIn(architect);
  await setCompanyRole(s, directory, ceo, "architect", architect);
  const estimate = "ZAR 500 per month";
  const cost = { ...target, estimate };
  const readCost = () => readScopingCost(s, releaseId);
  const writeCost = (input: unknown, id = architectId) => saveScopingCost(s, directory, id, input);
  async function rejectCost(input: unknown, message?: string, id = architectId) {
    const before = await rows();
    await expect(writeCost(input, id)).rejects.toThrow(message);
    expect(await rows()).toEqual(before);
  }
  await insert("cost", 80, { estimate }, other, "estimate");
  await insert("cost", 81, { estimate }, releaseId, "draft");
  expect(await readCost()).toEqual({ estimate: null, revision: 0 });
  await rejectCost(cost, "owner", personId);
  for (const patch of [
    { workspace: "test" }, { release: "R9" }, { personId }, { expected: -1 }, { expected: 1.5 },
    { expected: 2147483647 }, { estimate: null },
  ]) await rejectCost({ ...cost, ...patch });
  const invalid = ["", " ZAR", "ZAR ", "a\nb", "a\0b", "a\x7fb", "a\x85b", "<", ">", "a".repeat(201)];
  for (const text of invalid) await rejectCost({ ...cost, estimate: text }, "Invalid");
  await s.q.update(p).set({ google_sub: "jasper-smoke" }).where(eq(p.id, architectId));
  await rejectCost(cost, "Scoping");
  await s.q.update(p).set({ google_sub: architect }).where(eq(p.id, architectId));
  await s.q.update(t).set({ smoke_run_id: "isolated" }).where(eq(t.key, key));
  await rejectCost(cost, "Scoping");
  await s.q.update(t).set({ smoke_run_id: null }).where(eq(t.key, key));
  await rejectCost({ ...cost, estimate: "1234567890" }, "held");
  expect(await writeCost(cost)).toEqual({ revision: 1 });
  const firstCost = (await rows()).find(x => x.release_id === releaseId && x.kind === "cost" && x.key === "estimate")!;
  expect(firstCost.recorded_by).toBe("person:" + architectId);
  expect(new Date(firstCost.recorded_at).toISOString()).toBe(firstCost.recorded_at);
  expect(await readCost()).toEqual({ estimate, revision: 1 });
  await rejectCost(cost, "Stale");
  await rejectCost({ ...cost, expected: 1 }, "Duplicate");
  const revise = { ...cost, expected: 1, estimate: "ZAR 600 per month" };
  const race = await Promise.allSettled([writeCost(revise), writeCost({ ...revise, estimate: "ZAR 700 per month" })]);
  expect(race.filter(x => x.status === "fulfilled")).toHaveLength(1);
  expect((await rows()).filter(x => x.release_id === releaseId && x.kind === "cost" && x.key === "estimate")).toHaveLength(2);
  let revision = 2;
  for (const bad of ["{", { estimate, extra: true }, ...invalid.map(text => ({ estimate: text }))]) {
    await insert("cost", ++revision, bad, releaseId, "estimate");
    expect(await readCost()).toEqual({ revision, estimate: null });
  }
  await rejectCost(revise, "Stale");
  expect(await writeCost({ ...cost, expected: revision })).toEqual({ revision: ++revision });
  await registerTestProject(s, { name: "intake", kind: "home" });
  const readReview = () => readScopingOverlap(s, key, "R1", at);
  const reviewInput = async () => {
    const { fingerprint, expected, today } = await readReview();
    return { ...target, fingerprint, expected, confirmed: true, dueOn: today };
  };
  const review = (input: unknown, who = personId) => saveScopingOverlap(s, directory, who, input);
  const events = (type: string) => s.q.select().from(s.t.event).where(eq(s.t.event.type, type));
  const initial = await reviewInput();
  expect((await readReview()).scopeChangedOn).toBe(at.slice(0, 10));
  await expect(review(initial, businessId)).rejects.toThrow("owner");
  for (const patch of [{ workspace: "test" }, { confirmed: false }, { checkedOn: at }, { personId }, { dueOn: "2000-01-01" }])
    await expect(review({ ...initial, ...patch })).rejects.toThrow();
  await expect(saveScopingOverlap(s, { employment: async () => "suspended" }, personId, initial)).rejects.toThrow("active");
  await s.q.update(r).set({ stage: 2 }).where(eq(r.id, releaseId));
  await expect(review(initial)).rejects.toThrow("Scoping");
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, releaseId));
  await review(initial);
  const today = initial.dueOn;
  expect((await readReview()).overlapOn).toBe(today);
  const plan = { initiative: key, release: "R1", project: "intake", kind: "scope", title: "Warehouse" };
  const scope = await planAdd(s, plan);
  expect(await readReview()).toMatchObject({ scopeChangedOn: today, overlapOn: null });
  await review(await reviewInput());
  const stale = await reviewInput();
  await planSet(s, scope.id, { expect: 1, scope_state: "in" });
  await expect(review(stale)).rejects.toThrow("Stale");
  expect((await readReview()).overlapOn).toBeNull();
  const fresh = await reviewInput();
  const winners = await Promise.allSettled([review(fresh), review(fresh)]);
  expect(winners.filter(x => x.status === "fulfilled")).toHaveLength(1);
  expect((await readReview()).overlapOn).toBe(today);
  const moved = await planAdd(s, { ...plan, release: "R2" });
  expect((await readReview()).overlapOn).toBe(today);
  await planSet(s, scope.id, { expect: 2, title: "Corrected" });
  expect((await readReview()).overlapOn).toBeNull();
  await review(await reviewInput());
  await planSet(s, scope.id, { expect: 3, title: "Corrected" });
  expect((await readReview()).overlapOn).toBeNull();
  const changes = (await events("scope.changed")).filter(x => x.item_id === scope.id);
  expect(changes).toHaveLength(3);
  expect(changes.map(x => JSON.parse(x.payload!).revision).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  expect(JSON.stringify(changes)).not.toContain("Corrected");
  const caller = { personId };
  const legacy = { initiative: key, release: "R1", stage: "scoping" as const, checkedOn: today, dueOn: today };
  await review(await reviewInput());
  const laterCheck = await addOverlapCheck(s, directory, caller, legacy);
  expect(await readReview()).toMatchObject({ expected: laterCheck.id, overlapOn: null });
  await addOverlapCheck(s, directory, caller, legacy, undefined, async () => { throw new Error("rollback"); })
    .then(() => { throw new Error("unexpected save"); }, error => expect(error.message).toBe("rollback"));
  expect((await readReview()).expected).toBe(laterCheck.id);
  const latest = await review(await reviewInput());
  const proof = (await events("scoping.overlap")).find(x => JSON.parse(x.payload!).checkId === latest.id)!;
  const e = s.t.event;
  await s.q.update(e).set({ ts: "invalid" }).where(eq(e.id, proof.id));
  expect((await readReview()).overlapOn).toBeNull();
  await s.q.update(e).set({ ts: proof.ts }).where(eq(e.id, proof.id));
  expect((await readReview()).overlapOn).toBe(today);
  const [duplicate] = await s.q.insert(e).values({ source: proof.source, type: proof.type, actor: proof.actor,
    ts: proof.ts, payload: proof.payload }).returning();
  expect((await readReview()).overlapOn).toBeNull();
  await s.q.delete(e).where(eq(e.id, duplicate!.id));
  await s.q.update(e).set({ ts: "2026-02-30T00:00:00Z" }).where(eq(e.id, changes[0]!.id));
  expect((await readReview()).scopeChangedOn).toBe("");
  await s.q.update(e).set({ ts: changes[0]!.ts }).where(eq(e.id, changes[0]!.id));
  await planSet(s, moved.id, { expect: 1, release: "R1" });
  expect(await readReview()).toMatchObject({ overlapOn: null, blocked: null });
  await planSet(s, moved.id, { expect: 2, release: "R2" });
  const testKey = "TEST-16";
  await initiative(s, testKey, 16);
  await s.q.update(t).set({ workspace: "test" }).where(eq(t.key, testKey));
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, testKey + "/R1"));
  await assignProjectRole(s, directory, ceo, testKey, "pm", pm);
  const question = await planAdd(s, { initiative: testKey, release: "R1", project: "intake",
    kind: "question", title: "When is the handover?", blocking: true });
  const answer = { initiative: testKey, release: "R1", workspace: "test", kind: "question", fields: {},
    id: question.id, expect: question.revision, resolution: "After dispatch" } as const;
  await expect(saveScoping(s, directory, businessId, answer)).rejects.toThrow("assigned PM");
  await saveScoping(s, directory, personId, answer);
  expect(await planRead(s, question.id)).toMatchObject({ status: "closed", resolution: answer.resolution });
  const testInput = { ...initial, initiative: testKey, workspace: "test" };
  await expect(review({ ...testInput, workspace: "live" })).rejects.toThrow("Scoping");
  const testCheck = await review(testInput);
  expect((await readScopingOverlap(s, testKey, "R1", at)).overlapOn).toBe(today);
  await addOverlapCheck(s, directory, caller, { ...legacy, initiative: testKey, checkedOn: "2099-01-01", dueOn: "2099-01-01" });
  const future = await readScopingOverlap(s, testKey, "R1", at);
  expect(future.overlapOn).toBeNull();
  expect(future.expected).not.toBe(testCheck.id);
  await expect(review({ ...testInput, expected: future.expected })).rejects.toThrow("Stale");
  expect((await readReview()).expected).toBe(latest.id);
  const document = await createItem(s, { type: "reference", title: "Notice", projectId: "intake" });
  const readConditions = async () => readScopingConditions(s, releaseId, await packV2(s, target));
  expect((await readConditions()).rows).toHaveLength(15);
  await linkNotice(s, releaseId, document, 1);
  const empty = (await readConditions()).rows;
  expect(empty).toHaveLength(16);
  const partial = { ...target, rows: empty.map((row, n) => n ? row : { ...row, owner: "Lead" }) };
  const fill = (list: typeof empty) => list.map(row => ({
    ...row, owner: "Lead", evidence: "Log", passRule: "Checked", validity: "One day",
  }));
  const full = { ...target, rows: fill(empty), expected: 1 };
  const write = (data: unknown, who = personId) => saveScopingConditions(s, directory, who, data);
  async function refuse(data: unknown, message?: string, who = personId) {
    const before = await rows();
    await expect(write(data, who)).rejects.toThrow(message);
    expect(await rows()).toEqual(before);
  }
  await refuse(partial, "owner", businessId);
  await refuse({ ...partial, workspace: "test" }, "Scoping");
  await refuse({ ...partial, expected: 2147483647 }, "Invalid");
  await refuse({ ...target, rows: empty });
  await refuse({ ...target, rows: partial.rows.slice(0, -1) });
  await refuse({ ...target, rows: [...partial.rows, empty[0]] });
  for (const patch of [{ key: "other" }, { step: 2 }, { owner: " Lead" }, { extra: 1 }, { evidence: "<" },
    { validity: "a\nb" }, { passRule: "x".repeat(301) }])
    await refuse({ ...target, rows: [{ ...partial.rows[0], ...patch }, ...empty.slice(1)] });
  const linked = empty.at(-1)!;
  await refuse({ ...target, rows: [...partial.rows.slice(0, -1), { ...linked, binding: { ...linked.binding, document: "999" } }] });
  await s.q.update(p).set({ google_sub: "jasper-smoke" }).where(eq(p.id, personId));
  await refuse(partial, "Scoping");
  await s.q.update(p).set({ google_sub: pm }).where(eq(p.id, personId));
  await s.q.update(t).set({ smoke_run_id: "isolated" }).where(eq(t.key, key));
  await refuse(partial, "Scoping");
  await s.q.update(t).set({ smoke_run_id: null }).where(eq(t.key, key));
  await refuse({ ...target, rows: [{ ...empty[0], validity: "1234567890" }, ...empty.slice(1)] }, "held");
  expect(await write(partial)).toEqual({ revision: 1 });
  expect((await rows()).find(x => x.kind === "condition")?.recorded_by).toBe("person:" + personId);
  expect(await readConditions()).toMatchObject({ current: true, rows: partial.rows });
  await refuse(partial, "Stale");
  await refuse({ ...partial, expected: 1, rows: empty });
  await refuse({ ...partial, expected: 1, rows: [...partial.rows].reverse() }, "Duplicate");
  const concurrent = await Promise.allSettled([write(full), write(full)]);
  expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect((await rows()).filter(x => x.kind === "condition")).toHaveLength(2);
  expect(await readConditions()).toMatchObject({ current: true, rows: full.rows });
  await editItem(s, document, { body: "Revised" });
  expect((await readConditions()).available).toBe(false);
  await refuse({ ...full, expected: 2 }, "unavailable");
  await linkNotice(s, releaseId, document, 2);
  const changed = await readConditions();
  expect(changed.current).toBe(false);
  expect(changed.rows[0]?.owner).toBe("Lead");
  expect(changed.rows.at(-1)?.owner).toBe("");
  await refuse({ ...full, expected: 2 }, "Stale");
  await insert("condition", 3, "{", releaseId, "rollout");
  expect(await readConditions()).toMatchObject({ revision: 3, current: false });
  const repaired = fill(changed.rows);
  await insert("condition", 4, { rows: [{ ...repaired[0], owner: " Lead" }, ...repaired.slice(1)] }, releaseId, "rollout");
  expect(await readConditions()).toMatchObject({ revision: 4, current: false });
  const fixed = { ...target, expected: 4, rows: repaired };
  expect(await write(fixed)).toEqual({ revision: 5 });
  const later = { ...fixed, expected: 5, rows: changed.rows };
  const nextCost = { ...revise, expected: revision };
  await s.q.insert(s.t.packageSnapshot).values(snapshot);
  await expect(record(privacyRepair)).rejects.toThrow("Scoping");
  await expect(review(await reviewInput())).rejects.toThrow("Scoping");
  await refuse(later, "Scoping");
  await rejectCost(nextCost, "Scoping");
  await rejectCost({ ...nextCost, estimate: "1234567890" }, "Scoping");
  await reject(update, "Scoping");
  await reject({ ...sensitive, expected: i }, "Scoping");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(3);
  await s.q.insert(s.t.event).values({ ts: at, source: "jasper", type: "release.refused", actor: "person:" + businessId,
    payload: JSON.stringify({ release: releaseId, snapshot: snapshot.id, reason: "Revise" }) });
  expect(await record(privacyRepair)).toEqual({ revision: 5 });
  const checked = await review(await reviewInput());
  await s.q.insert(s.t.overlapMatch).values({ check_id: checked.id, kind: "project", target: "Example",
    note: "Compare", recorded_on: today, recorded_by: checked.recorded_by });
  expect((await readReview()).overlapOn).toBeNull();
  await expect(review(await reviewInput())).rejects.toThrow("Stale");
  expect(await write(later)).toEqual({ revision: 6 });
  expect(await writeCost(nextCost)).toEqual({ revision: ++revision });
  await endCompanyRole(s, directory, ceo, "architect", architect);
  await rejectCost({ ...cost, expected: revision }, "owner");
  await s.q.update(r).set({ stage: 5 }).where(eq(r.id, releaseId));
  expect((await steeringList(s)).rows.find(row => row.id === releaseId)?.cost).toBe(revise.estimate);
  await s.q.update(r).set({ stage: 3 }).where(eq(r.id, releaseId));
  expect(await save(update)).toEqual({ revision: ++i });
  expect(await save({ ...response, expected: i })).toEqual({ revision: ++i });
  expect(await s.q.select().from(s.t.packageSnapshot)).toEqual([snapshot]);
  await appointGrant(s, directory, business, grant);
  await check(f, i, true, true);
  await insert("incident", 2147483647, incident);
  await reject({ ...update, expected: 2147483647 }, "Invalid");
  i = 2147483647;
  await endProjectRole(s, directory, sponsor, key, "pm");
  await expect(record({ version: (await privacy()).version, answer: "no" })).rejects.toThrow("Assigned PM");
  await refuse({ ...fixed, expected: 6 }, "owner");
  await setReleaseState(s, releaseId, { from: "active", to: "closed", reason: "Complete" });
  await check(f, i, false, true);
}
