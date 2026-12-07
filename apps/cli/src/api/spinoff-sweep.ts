// `ob spinoff sweep` over the API: git, the processes and T3 are read here, the live rows come from every server.
import { leaseHolderId } from "../../../../platform/cli-coord/src/lease.ts";
import type { SpinoffLive } from "../../../../platform/cli-coord/src/spinoff-live.ts";
import { emitWorktreeSweep, sweepArgs, sweepWorktrees, type SweepSource } from "../../../../platform/cli-coord/src/worktree-sweep.ts";
import { AppError } from "../errors.ts";
import { readT3Seam } from "../t3/read.ts";
import { ApiError, type ApiClient } from "./client.ts";
import type { ApiCtx } from "./client-handlers.ts";
import { loadServersConfig } from "./servers.ts";
import { apiSpinoffSteps, launchConfig } from "./spinoff-client.ts";

/** The live read. Only a whole answer counts: an old host or a scoped token must never read as "nothing is live". */
async function liveOf(client: ApiClient): Promise<SpinoffLive> {
  let live: Partial<SpinoffLive> | null;
  try {
    live = await client.spinoffLive();
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) throw new AppError(`a project-scoped token cannot run spinoff sweep, it does not see every row (${e.message})`);
    if (e instanceof ApiError && (e.status === 404 || e.status === 400)) throw new AppError(`the host is too old for spinoff sweep, deploy it first (${e.message.split("\n")[0]})`);
    throw e;
  }
  if (![live?.spinoffs, live?.leases, live?.role_threads, live?.agents].every(Array.isArray)) throw new AppError("the host's answer is not a live-rows answer");
  return live as SpinoffLive;
}

function source(client: ApiClient, label: string, swept: boolean): SweepSource {
  return {
    label,
    swept,
    live: () => liveOf(client),
    projects: async () => (await client.projects()).projects,
    checkouts: async () => launchConfig((await client.spinoffConfig()).config).repoCheckouts,
    releaseExpired: async (resource) => (await client.releaseLease(resource, { holder: leaseHolderId() })).released,
    agentDone: async (id) => (await apiSpinoffSteps(client).agentDone(id)).error,
  };
}

export async function apiWorktreeSweep(ctx: ApiCtx): Promise<void> {
  const { servers } = ctx;
  // OMNISLASH_API wins over the servers file, which would leave the rows of the servers it names unread.
  const unread = servers ? null : loadServersConfig();
  if (unread) throw new AppError(`spinoff sweep reads the rows of every server in ${unread.path}, and OMNISLASH_API hides that file: unset it and run again. Nothing was deleted`);
  // `--server` picks whose projects are swept. The rows of both are read either way.
  const chosen = ctx.looped ? null : (servers?.labelOf(ctx.client) ?? null);
  const sources = servers
    ? servers.labels().map((label) => source(servers.client(label), servers.describe(label), chosen === null || chosen === label))
    : [source(ctx.client, "the API host", true)];
  emitWorktreeSweep(ctx, await sweepWorktrees({ ...sweepArgs(ctx), sources, t3: () => readT3Seam(), cwd: ctx.cwd }));
}
