import { and, eq, inArray, or } from "drizzle-orm";
import { admissionMap, getConfig } from "../../../apps/cli/src/config.ts";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { AppError } from "../../../apps/cli/src/errors.ts";
import { getItem } from "../../../apps/cli/src/items.ts";
import type { SpinoffRow } from "./commands/spinoff.ts";
import { liveHold, repoSlotKey } from "./lease.ts";
import { discoverProjectScopes } from "./project-scopes.ts";
import { explainAffectedProjects } from "./project-graph.ts";
import { scopeCompatibility } from "./scope-compatibility.ts";
import { buildScopeFor } from "./spinoff-check.ts";
import { rowItemId } from "./spinoff-item.ts";
import { repoSlotKeyFor } from "./spinoff-repo-slot.ts";

export function digest(token: string) {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export async function lockProject(s: Store, row: SpinoffRow) {
  const id = await rowItemId(s, row);
  const project = id && (await getItem(s, id))?.project_id;
  if (!project) return null;
  if (s.kind === "postgres") {
    const lock = s.q.select().from(s.t.project).where(eq(s.t.project.id, project));
    await (lock as unknown as { for(mode: "no key update"): Promise<unknown> }).for("no key update");
    if ((await getItem(s, id))?.project_id !== project) throw new AppError("project changed during claim");
  }
  return project;
}

// Only host-configured checkouts qualify. Never run a fetch or use a path supplied by a drain.
async function hostGraph(s: Store, project: string) {
  try {
    const root = JSON.parse(await getConfig(s, "repo_checkouts") ?? "{}")[project];
    if (typeof root !== "string" || !root.startsWith("/")) return;
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "--no-optional-locks", "-C", root, ...args], { timeout: 3000 });
      if (!result.success) throw new Error("unavailable checkout");
      return result.stdout.toString().trim();
    };
    const base = git("rev-parse", "refs/remotes/origin/main");
    if (base !== git("rev-parse", "HEAD") || git("status", "--porcelain")) return;
    const { scopeFor } = discoverProjectScopes(root);
    return { base, owner: scopeFor, impact: (ids: string[]) => explainAffectedProjects(root, ids) };
  } catch {
    return;
  }
}

type Decision = { error: string } | {
  scoped: boolean;
  token: string | null;
  scope: Awaited<ReturnType<typeof buildScopeFor>>;
  base: string | null;
};

export async function admission(s: Store, row: SpinoffRow, project: string, capable: boolean, confirming?: { base: string | null }): Promise<Decision | null> {
  const key = repoSlotKey(project);
  const enabled = admissionMap(await getConfig(s, "scoped_admission_by_repo") ?? "{}")[project] === true;
  const { scopeClaim: c, spinoff: r, item: i } = s.t;
  const active = await s.q.select({ row: r, claim: c }).from(r)
    .leftJoin(c, eq(c.row_id, r.id)).leftJoin(i, eq(i.id, r.item_id))
    .where(and(inArray(r.status, ["launching", "launched", "ready-for-gate"]),
      or(eq(c.project_id, project), eq(i.project_id, project))));
  const blocked = (id: number) => ({ error: `${key} protected by row #${id} until integration or cancellation` });
  if (!enabled && !confirming) {
    const retained = active.find(a => a.claim);
    return retained ? blocked(retained.row.id) : null;
  }
  const graph = enabled && capable && !row.trial_leg ? await hostGraph(s, project) : undefined;
  const scope = await buildScopeFor(s, row.ticket_ref, row.item_id);
  const scoped = !!graph && (!confirming || confirming.base === graph.base) && !!scope.writes?.length && scopeCompatibility(scope, [], graph).verdict === "start";
  const hold = await liveHold(s, key);
  if (hold) return { error: `${key} held by ${hold.holder}` };
  for (const { row: other, claim } of active) {
    if (other.id === row.id) continue;
    if (!claim && !(await repoSlotKeyFor(s, other, true))) continue;
    if (!scoped || !claim?.snapshot || claim.base_sha !== graph.base) return blocked(other.id);
    const current = await buildScopeFor(s, other.ticket_ref, other.item_id);
    if (JSON.stringify(current) !== claim.snapshot ||
        scopeCompatibility(scope, [{ id: other.id, scope: current }], graph).verdict !== "start") return blocked(other.id);
  }
  if (confirming) return { scoped, token: null, scope, base: scoped ? graph.base : null };
  const token = capable ? crypto.randomUUID() : null;
  await s.q.insert(c).values({
    row_id: row.id, project_id: project, generation: token ? digest(token) : "legacy:" + crypto.randomUUID(),
    base_sha: scoped ? graph.base : null, snapshot: scoped ? JSON.stringify(scope) : null,
  });
  return { scoped, token, scope, base: scoped ? graph.base : null };
}

/** Release exactly the reservation read under the project lock, never its successor. */
export async function releaseReservation(s: Store, claim: { row_id: number; generation: string }) {
  const c = s.t.scopeClaim;
  const removed = await s.q.delete(c).where(and(eq(c.row_id, claim.row_id), eq(c.generation, claim.generation))).returning();
  if (!removed.length) throw new AppError("stale reservation");
}
