// `ob project-move export|import|verify|archive`: move whole projects from this server's database to another.
//
// LOCAL ONLY: each step reads and writes the database of the server it runs on, and the files between the
// steps are carried by hand. Every step prints its report and also writes it to report-<step>.txt beside the
// manifest; a step that finds a mismatch or leaves rows behind exits 1.
import type { Ctx } from "../ctx.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { listProjects } from "../project.ts";
import { archiveMove, exportMove, importMove, verifyMove, type StepResult } from "../project-move.ts";

const USAGE = [
  "ob project-move export <project>... --out <dir>",
  "ob project-move import <dir>",
  "ob project-move verify <dir>",
  "ob project-move archive --manifest <dir>/manifest.json",
].join("\n");

function dirArg(ctx: Ctx): string {
  const dir = ctx.args[1]?.trim();
  if (!dir) throw new UsageError(`the export directory is required\n${USAGE}`);
  return dir;
}

/** Each argument is a project id or name; one that is neither stays as typed, so export names it. */
async function projectIds(ctx: Ctx, names: string[]): Promise<string[]> {
  const projects = await listProjects(ctx.store);
  return names.map((n) => projects.find((p) => p.id === n)?.id ?? projects.find((p) => p.name === n)?.id ?? n);
}

async function step(ctx: Ctx): Promise<StepResult> {
  const sub = ctx.args[0];
  if (sub === "export") {
    const names = ctx.args.slice(1).map((a) => a.trim()).filter((a) => a.length > 0);
    if (names.length === 0) throw new UsageError(`at least one project is required\n${USAGE}`);
    if (!ctx.flags.out) throw new UsageError(`--out is required\n${USAGE}`);
    return exportMove(ctx.store, [...new Set(await projectIds(ctx, names))], ctx.flags.out);
  }
  if (sub === "import") return importMove(ctx.store, dirArg(ctx));
  if (sub === "verify") return verifyMove(ctx.store, dirArg(ctx));
  if (sub === "archive") {
    if (!ctx.flags.manifest) throw new UsageError(`--manifest is required\n${USAGE}`);
    return archiveMove(ctx.store, ctx.flags.manifest);
  }
  throw new UsageError(USAGE);
}

export async function cmdProjectMove(ctx: Ctx): Promise<void> {
  const result = await step(ctx);
  print(result.report);
  if (!result.ok) ctx.exit = 1;
}
