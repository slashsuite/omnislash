import { expect, test } from "bun:test";
import { matchesProjectAssignmentScope as matches } from "../../../apps/cli/src/project-assignment-scope.ts";

const project = { workspace: "test", key: "Atlas", actor_person_id: 7 } as const;
const personal = { kind: "personal", person_id: 7 } as const;
const organization = { kind: "organization", organization_key: "North" } as const;
const target = { ...project, confirmed: true, owner: personal } as const;
const pm = { ...project, owner: { ...personal }, kind: "personal-pm" } as const;
const team = { ...target, owner: organization };
const role = { ...project, owner: { ...organization }, kind: "organization-role", episode_id: "first" } as const;
const identity = { person_id: 7, issuer: "https://accounts.google.com", subject: "Work" };
const episode = { ...identity, id: "first", organization_key: "North", removed_at: null };
const work = { ...identity, work_verified_at: "verified", disabled_at: null };
const reservation = { ...identity, verified_at: "verified", revoked_at: null };

test("ownership alone gives no PM scope and each project and workspace requires its own assignment", () => {
  expect(matches(target, null)).toBe(false);
  expect(matches(target, pm)).toBe(true);
  for (const change of [{ key: "atlas" }, { workspace: "live" as const }]) {
    expect(matches({ ...target, ...change }, pm)).toBe(false);
    expect(matches({ ...target, ...change }, { ...pm, ...change })).toBe(true);
  }
  expect(matches(target, { ...pm, actor_person_id: 8 })).toBe(false);
  expect(matches(target, { ...pm, owner: { ...personal, person_id: 8 } })).toBe(false);
  expect(matches({ ...target, actor_person_id: 8 }, { ...pm, actor_person_id: 8 })).toBe(false);
  expect(matches(target, pm, { ...episode, removed_at: "ended" },
    { ...work, disabled_at: "ended" }, { ...reservation, revoked_at: "ended" })).toBe(true);
});

for (const kind of ["organization-role", "organization-grant"] as const) {
  test(kind + " expires with its episode even on an otherwise identical rejoin", () => {
    const assignment = { ...role, kind };
    const rejoined = { ...episode, id: "second" };
    expect(matches(team, assignment, episode, work, reservation)).toBe(true);
    expect(matches(team, assignment, { ...episode, removed_at: "ended" }, work, reservation)).toBe(false);
    expect(matches(team, assignment, rejoined, work, reservation)).toBe(false);
    expect(matches(team, { ...assignment, episode_id: "second" }, rejoined, work, reservation)).toBe(true);
    const owner = { ...organization, organization_key: "South" };
    const other = { ...episode, organization_key: "South", id: "other" };
    expect(matches({ ...team, owner }, assignment, other, work, reservation)).toBe(false);
    expect(matches({ ...team, owner }, { ...assignment, owner, episode_id: "other" }, other, work, reservation)).toBe(true);
  });
}

test("all three active records must bind the same verified work identity", () => {
  expect(matches(team, null, episode, work, reservation)).toBe(false);
  expect(matches(team, role, episode, null, reservation)).toBe(false);
  expect(matches(team, role, episode, { ...work, disabled_at: "ended" }, reservation)).toBe(false);
  expect(matches(team, role, episode, work, { ...reservation, revoked_at: "ended" })).toBe(false);
  expect(matches(team, role, { ...episode, organization_key: "north" }, work, reservation)).toBe(false);
  for (const change of [{ person_id: 8 }, { issuer: "accounts.google.com" }, { subject: "work" }]) {
    expect(matches(team, role, { ...episode, ...change }, work, reservation)).toBe(false);
    expect(matches(team, role, episode, { ...work, ...change }, reservation)).toBe(false);
    expect(matches(team, role, episode, work, { ...reservation, ...change })).toBe(false);
  }
  for (const change of [{ issuer: "accounts.google.com" }, { subject: "jasper-smoke" }, { subject: " Work" }, { subject: "" }]) {
    expect(matches(team, role, { ...episode, ...change }, { ...work, ...change }, { ...reservation, ...change })).toBe(false);
  }
  expect(matches(team, role, episode, { ...work, work_verified_at: " " }, reservation)).toBe(false);
  expect(matches(team, role, episode, work, { ...reservation, verified_at: "" })).toBe(false);
});

// Exercise malformed snapshots outside the static contract.
const check = matches as (...args: unknown[]) => boolean;

test("missing pins and mixed or unknown shapes fail closed", () => {
  for (const inputs of [[target, pm], [team, role, episode, work, reservation]]) {
    inputs.forEach((record, index) => {
      for (const key of Object.keys(record)) {
        const copy = { ...record };
        Reflect.deleteProperty(copy, key);
        expect(check(...Array.from<unknown>(inputs).with(index, copy))).toBe(false);
      }
      for (const invalid of [undefined, null, [], 7]) {
        expect(check(...Array.from<unknown>(inputs).with(index, invalid))).toBe(false);
      }
    });
  }
  for (const owner of [null, { kind: "unresolved" }, { ...personal, organization_key: "North" }, { ...personal, kind: "other" }]) {
    expect(check({ ...target, owner }, { ...pm, owner })).toBe(false);
  }
  for (const change of [{ confirmed: false }, { confirmed: 1 }, { email: "ignored" }]) {
    expect(check({ ...target, ...change }, pm)).toBe(false);
  }
  for (const change of [{ episode_id: undefined }, { kind: "organization-role" }, { kind: "other" }, { employment: true }]) {
    expect(check(target, { ...pm, ...change })).toBe(false);
  }
  for (const change of [{ kind: "personal-pm" }, { kind: "other" }, { person_id: 7 }, { owner: personal }]) {
    expect(check(team, { ...role, ...change }, episode, work, reservation)).toBe(false);
  }
});

test("matching malformed pins never establish scope", () => {
  for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "7"]) {
    const pins = { actor_person_id: id, owner: { ...personal, person_id: id } };
    expect(check({ ...target, ...pins }, { ...pm, ...pins })).toBe(false);
  }
  for (const pins of [{ workspace: "other" }, { key: 7 }]) {
    expect(check({ ...target, ...pins }, { ...pm, ...pins })).toBe(false);
  }
  for (const key of ["", " ", " Atlas", "Atlas "]) {
    const owner = { ...organization, organization_key: key };
    expect(matches({ ...target, key }, { ...pm, key })).toBe(false);
    expect(matches({ ...team, owner }, { ...role, owner }, { ...episode, organization_key: key }, work, reservation)).toBe(false);
    expect(matches(team, { ...role, episode_id: key }, { ...episode, id: key }, work, reservation)).toBe(false);
  }
});

test("comparison preserves snapshots and ignores unrelated identity fields", () => {
  const inputs = [team, role, episode, { ...work, email: "ignored" }, { ...reservation, handle: "ignored" }] as const;
  const before = structuredClone(inputs);
  expect(matches(...inputs)).toBe(true);
  expect(inputs).toEqual(before);
});
