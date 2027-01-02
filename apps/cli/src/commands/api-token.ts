



import type { Ctx } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import { print, warn } from "../output.ts";
import { eventsBetweenFor, parsePayload } from "../events.ts";
import {
  TokensFileError,
  newToken,
  readTokensForEdit,
  sha256Hex,
  tokensPath,
  writeTokens,
  type ScopedTokenEntry,
} from "../api/scoped-tokens.ts";
import { OB_API_SCOPABLE_FAMILIES } from "../api/contract.ts";

const USAGE = ["ob api-token add <user> --project <p>[,<p>...] [--thread <id>[,<id>...]]", "ob api-token list [--json]", "ob api-token revoke <user>"].join("\n");

function read(path: string): ScopedTokenEntry[] {
  try {
    return readTokensForEdit(path);
  } catch (e) {
    if (e instanceof TokensFileError) throw new AppError(e.message);
    throw e;
  }
}

function userArg(ctx: Ctx): string {
  const user = ctx.args[1]?.trim();
  if (!user) throw new UsageError(`a user is required\n${USAGE}`);
  if (user === "admin") throw new UsageError("'admin' is the ~/.ob_api_token holder and cannot be a scoped user");
  return user;
}

export async function cmdApiToken(ctx: Ctx): Promise<void> {
  const sub = ctx.args[0];
  const path = tokensPath();
  if (sub === "add") {
    const user = userArg(ctx);
    const projects = (ctx.flags.project ?? "").split(",").map((p) => p.trim()).filter((p) => p.length > 0);
    if (projects.length === 0) throw new UsageError(`--project is required\n${USAGE}`);
    const threads = ctx.flags.thread === undefined ? undefined : String(ctx.flags.thread).split(",").map((t) => t.trim()).filter((t) => t.length > 0);
    if (threads !== undefined && threads.length === 0) throw new UsageError(`--thread names no thread\n${USAGE}`);
    const entries = read(path);
    if (entries.some((e) => e.user === user)) throw new AppError(`'${user}' already has a token; revoke it first (ob api-token revoke ${user})`);
    const token = newToken();
    const entry: ScopedTokenEntry = { user, sha256: sha256Hex(token), projects, families: [...OB_API_SCOPABLE_FAMILIES] };
    if (threads !== undefined) entry.threads = threads;
    writeTokens([...entries, entry], path);

    print(token);
    return;
  }
  if (sub === "list") {
    const rows = read(path).map((e) => ({ user: e.user, projects: e.projects, families: e.families, ...(e.threads === undefined ? {} : { threads: e.threads }) }));
    if (ctx.flags.json) {
      print(JSON.stringify({ path, tokens: rows }, null, 2));
      return;
    }
    if (rows.length === 0) {
      print(`no scoped API tokens (${path})`);
      return;
    }
    for (const r of rows) print(`${r.user}  projects: ${r.projects.join(", ")}  families: ${r.families.join(", ")}${r.threads ? `  threads: ${r.threads.join(", ")}` : ""}`);
    return;
  }
  if (sub === "revoke") {
    const user = userArg(ctx);
    const entries = read(path);
    const kept = entries.filter((e) => e.user !== user);
    if (kept.length === entries.length) throw new AppError(`no scoped API token for '${user}'`);

    writeTokens(kept, path);
    print(`revoked ${user}`);


    if ((ctx.store.kind as string) === "api-client") {
      warn(`ob: cannot list the secrets '${user}' read: run ob api-token revoke on the API host`);
      return;
    }
    const toRotate = new Map<string, [project: string, name: string]>();
    for (const row of await eventsBetweenFor(ctx.store, { type: "project_secret.read", actor: user })) {

      const p = parsePayload<{ project?: unknown; name?: unknown }>(row);
      if (typeof p.project === "string" && typeof p.name === "string") toRotate.set(`${p.project}\0${p.name}`, [p.project, p.name]);
    }
    if (toRotate.size === 0) return;
    print(`rotate these (read by ${user}, still known):`);
    for (const key of [...toRotate.keys()].sort()) {
      const [project, name] = toRotate.get(key)!;
      print(`  ${project}/${name}`);
    }
    return;
  }
  throw new UsageError(sub ? `unknown api-token subcommand '${sub}'\n${USAGE}` : USAGE);
}
