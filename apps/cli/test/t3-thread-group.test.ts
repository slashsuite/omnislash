import { expect, test } from "bun:test";
import { buildMembership, skipReason, teamGroup } from "../src/t3/thread-group.ts";

const slash = { name: "slash", icon: "⚔️", display_name: "Slash", members: ["web", "app"], machines: [], threads: [], created_at: "" };
const projects = [
  { id: "web", name: "Website", team_name: "slash" },
  { id: "app", name: "App", team_name: "slash" },
  { id: "trees", name: "Trees", team_name: "igrow" },
  { id: "loose", name: "Loose", team_name: null },
];
const binding = { threadId: "bound", proof: "bound", here: true, active: true };

test("team UUID is stable across labels and local project IDs", () => {
  const group = teamGroup(slash);
  expect(group).toEqual({ id: "d85b17d8-ecc1-5962-b636-500f40a8c964", name: "Slash", icon: { kind: "emoji", emoji: "⚔️" } });
  expect(teamGroup({ name: "slash", icon: null, display_name: " " })).toEqual({ id: group.id, name: "slash" });
  expect(teamGroup({ ...slash, name: "igrow" }).id).not.toBe(group.id);
});

test("both project identities must resolve uniquely and still belong to the same visible team", () => {
  const reason = (repo: string, item: string | null, dirs = {}, visible = projects, team = slash) =>
    skipReason(team, { ...binding, membership: buildMembership(repo, item, visible, dirs) });
  expect(reason("app", "Website")).toBeNull();
  expect(reason("/src/app", "web")).toBeNull();
  expect(reason("trees", "app")).toBe("conflicting membership");
  expect(reason("app", null)).toBe("unknown membership");
  expect(reason("loose", "app")).toBe("unknown membership");
  expect(reason("app", "web", {}, projects.slice(1))).toBe("unknown membership");
  expect(reason("app", "web", {}, projects.slice(0, 1))).toBe("unknown membership");
  expect(reason("app", "web", {}, projects, { ...slash, members: ["app"] })).toBe("unknown membership");
  expect(reason("app", "web", { app: "/src/app", trees: "/src/app" })).toBe("ambiguous membership");
  expect(reason("web", "app", {}, [...projects, { id: "extra", name: "app", team_name: "slash" }])).toBe("ambiguous membership");
});

test("proof is specific to the active local binding", () => {
  expect(skipReason(slash, binding)).toBeNull();
  expect(skipReason(slash, { ...binding, here: false })).toBe("other host");
  expect(skipReason(slash, { ...binding, active: false })).toBe("inactive");
  expect(skipReason(slash, { ...binding, proof: "previous" })).toBe("unverified");
  expect(skipReason(slash, { ...binding, proof: null })).toBe("unverified");
});
