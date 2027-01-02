import { expect, test } from "bun:test";
import {
  previewProjectOwnership,
  recheckProjectOwnership,
  type OwnershipSnapshot,
} from "../../../apps/cli/src/project-ownership-review.ts";

function snapshot() {
  const contact = { email: "sam@example.invalid" };
  const atlas = { workspace: "test" as const, title: "Atlas", business: "Acme", privateNote: "omit" };
  return {
    workspace: "test",
    projects: [
      { ...atlas, key: "b" },
      { ...atlas, key: "A" },
      { ...atlas, key: "a", title: "Other" },
    ],
    catalog: [
      { ...contact, kind: "personal", id: 7, name: "Sam", handle: "@west" },
      { kind: "personal", id: 8, name: "Sam", handle: "@east" },
      { kind: "organization", id: "7", name: "Acme", handle: "@north" },
      { kind: "organization", id: "8", name: "Acme", handle: "@south" },
    ],
    choices: [
      { key: "a", kind: "unresolved" },
      { key: "b", kind: "organization", id: "7" },
      { key: "A", kind: "personal", id: 7 },
    ],
  } satisfies OwnershipSnapshot;
}

test("displays only detached public fields in exact key order and leaves matching business unresolved", () => {
  const input = snapshot();
  const preview = previewProjectOwnership(input);
  input.projects[0]!.business = "Edited";
  input.catalog[0]!.name = "Edited";
  input.choices[0]!.key = "Edited";
  const atlas = { workspace: "test" as const, title: "Atlas", business: "Acme" };
  expect(preview).toStrictEqual({
    workspace: "test",
    rows: [
      { ...atlas, key: "A", owner: { kind: "personal", id: 7, name: "Sam", handle: "@west" } },
      { ...atlas, key: "a", title: "Other", owner: { kind: "unresolved" } },
      { ...atlas, key: "b", owner: { kind: "organization", id: "7", name: "Acme", handle: "@north" } },
    ],
  });
  const fresh = snapshot();
  fresh.projects.reverse();
  fresh.choices.reverse();
  fresh.catalog.reverse();
  expect(recheckProjectOwnership(preview, fresh)).toBe(true);
});

test("validates every catalog entry and requires one exact, typed choice per project", () => {
  const original = previewProjectOwnership(snapshot());
  const invalid: Record<string, (s: ReturnType<typeof snapshot>) => void> = {
    scope: s => Object.assign(s, { workspace: "all" }),
    mixed: s => Object.assign(s.projects[0]!, { workspace: "live" }),
    blankKey: s => { s.projects[0]!.key = s.choices[1]!.key = " "; },
    duplicateProject: s => { s.projects[1]!.key = "b"; },
    duplicateChoice: s => { s.choices[0]!.key = "A"; },
    missing: s => s.choices.shift(),
    extra: s => s.choices.push({ key: "extra", kind: "unresolved" }),
    inexact: s => { s.choices[2]!.key = " A"; },
    unknown: s => Object.assign(s.choices[1]!, { id: " 7" }),
    stale: s => s.catalog.shift(),
    wrongType: s => Object.assign(s.choices[2]!, { id: "7" }),
    dual: s => Object.assign(s.choices[2]!, { organizationKey: "7" }),
    unresolvedId: s => Object.assign(s.choices[0]!, { id: 7 }),
    choiceKind: s => Object.assign(s.choices[2]!, { kind: "team" }),
    catalogKind: s => Object.assign(s.catalog[1]!, { kind: "team" }),
    zero: s => Object.assign(s.catalog[1]!, { id: 0 }),
    fractional: s => Object.assign(s.catalog[1]!, { id: 1.5 }),
    unsafe: s => Object.assign(s.catalog[1]!, { id: Number.MAX_SAFE_INTEGER + 1 }),
    blankId: s => Object.assign(s.catalog[3]!, { id: " " }),
    duplicateId: s => Object.assign(s.catalog[3]!, { id: "7" }),
    blankName: s => { s.catalog[1]!.name = " "; },
    missingPrefix: s => { s.catalog[1]!.handle = "east"; },
    emptyHandle: s => { s.catalog[1]!.handle = "@"; },
    collision: s => { s.catalog[3]!.handle = "@NORTH"; },
    sharpS: s => { s.catalog[0]!.handle = "@ß"; s.catalog[1]!.handle = "@ẞ"; },
    duplicate: s => { s.catalog[1]!.handle = "@west"; },
  };
  for (const [label, mutate] of Object.entries(invalid)) {
    const fresh = snapshot();
    mutate(fresh);
    expect(() => previewProjectOwnership(fresh), label).toThrow();
    expect(recheckProjectOwnership(original, fresh), label).toBe(false);
  }
});

test("rejects valid replacements and edits even when labels or digits still match", () => {
  const original = previewProjectOwnership(snapshot());
  const changes: Record<string, (s: ReturnType<typeof snapshot>) => void> = {
    sameLabel: s => Object.assign(s.choices[1]!, { id: "8" }),
    idOnly: s => {
      Object.assign(s.catalog[0]!, { id: 9 });
      Object.assign(s.choices[2]!, { id: 9 });
    },
    kind: s => Object.assign(s.choices[2]!, { kind: "organization", id: "7" }),
    handle: s => { s.catalog[0]!.handle = "@West"; },
    name: s => { s.catalog[2]!.name = "New"; },
    title: s => { s.projects[2]!.title = "Updated"; },
    business: s => { s.projects[0]!.business = "Updated"; },
    key: s => { s.projects[2]!.key = s.choices[0]!.key = "other"; },
    removed: s => {
      s.projects.pop();
      s.choices.shift();
    },
    workspace: s => {
      Object.assign(s, { workspace: "live" });
      for (const project of s.projects) Object.assign(project, { workspace: "live" });
    },
  };
  for (const [label, mutate] of Object.entries(changes)) {
    const fresh = snapshot();
    mutate(fresh);
    expect(() => previewProjectOwnership(fresh), label).not.toThrow();
    expect(recheckProjectOwnership(original, fresh), label).toBe(false);
  }
});
