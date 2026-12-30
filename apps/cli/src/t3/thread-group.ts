import { createHash } from "node:crypto";
import { basename, isAbsolute, normalize } from "node:path";
import type { Project } from "../project.ts";
import type { Team, TeamView } from "../team.ts";
import type { T3Thread, T3ThreadGroup } from "./client.ts";

// UUIDv5 in the URL namespace. The slug alone identifies the team across stores and machines.
export function teamGroup(team: Pick<Team, "name" | "display_name" | "icon">): T3ThreadGroup {
  const hash = createHash("sha1")
    .update(Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex"))
    .update("https://github.com/slashsuite/omnislash/teams/" + team.name)
    .digest();
  hash[6] = (hash[6]! & 15) | 80;
  hash[8] = (hash[8]! & 63) | 128;
  const h = hash.toString("hex");
  const emoji = team.icon?.trim();
  return {
    id: [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join("-"),
    name: team.display_name?.trim() || team.name,
    ...(emoji ? { icon: { kind: "emoji", emoji } } : {}),
  };
}

type Member = Pick<Project, "id" | "name" | "team_name">;

/** Collect all matches first. Giving an exact slug priority can hide a conflicting checkout alias. */
export function buildMembership(repo: string, itemProject: string | null, projects: Member[], checkouts: Record<string, string>) {
  const aliases = new Set([repo, basename(repo)]);
  const path = isAbsolute(repo) ? repo : checkouts[repo] ?? checkouts[basename(repo)];
  if (path && isAbsolute(path)) {
    for (const [slug, dir] of Object.entries(checkouts)) {
      if (normalize(dir) === normalize(path)) aliases.add(slug);
    }
  }
  const repos = projects.filter(p => aliases.has(p.id) || aliases.has(p.name));
  const items = projects.filter(p => p.id === itemProject || p.name === itemProject);
  const matches = [...repos, ...items];
  const teams = new Set(matches.map(p => p.team_name));
  const reason = repos.length > 1 || items.length > 1 ? "ambiguous membership"
    : !repos.length || !items.length || matches.some(p => !p.team_name) ? "unknown membership"
    : teams.size !== 1 ? "conflicting membership" : null;
  return { teams, members: matches.map(p => p.id), team: reason ? null : repos[0]!.team_name, reason };
}

export interface Binding {
  threadId: string;
  here: boolean;
  active: boolean;
  proof: string | null;
  membership?: ReturnType<typeof buildMembership>;
}

/** The same decision gates a write and a preview. Proof always names a thread, never just a row. */
export function skipReason(team: TeamView, binding: Binding, thread?: T3Thread): string | null {
  const { threadId, membership } = binding;
  if (!binding.active || !threadId) return "inactive";
  if (!binding.here) return "other host";
  if (membership?.reason) return membership.reason;
  if (membership && (membership.team !== team.name || !membership.members.every(id => team.members.includes(id)))) return "unknown membership";
  if (binding.proof !== threadId) return "unverified";
  if (!thread) return null;
  if (thread.threadId !== threadId || thread.movedTo || thread.readOnly) return "unverified";
  if (thread.settled || thread.archived) return "inactive";
  if (thread.group != null) return "already grouped";
  return null;
}
