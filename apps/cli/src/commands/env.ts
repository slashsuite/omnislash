import type { Ctx } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import { print, printRaw, type Mode } from "../output.ts";
import type {
  ProjectSecretReadResponse,
  ProjectSecretRemoveResponse,
  ProjectSecretsResponse,
  ProjectSecretWriteResponse,
} from "../api/contract.ts";
import {
  projectSecretRead,
  projectSecretRemove,
  projectSecretRotate,
  projectSecretSet,
  projectSecretsList,
} from "../api/handlers.ts";

// `ob env`. One command, two backends: over the API the client calls the project secret routes; with
// no API the same handlers.ts functions run against the local store as "admin", so a local read is audited as
// an admin-token read is. The server decides what a caller may see; this file only formats.

/** The five calls `ob env` makes, whichever side of the wire the store is on. */
export interface EnvBackend {
  list(project: string): Promise<ProjectSecretsResponse>;
  read(project: string, req: { name: string; version?: number }): Promise<ProjectSecretReadResponse>;
  set(project: string, req: { name: string; value: string }): Promise<ProjectSecretWriteResponse>;
  rotate(project: string, req: { name: string; value: string }): Promise<ProjectSecretWriteResponse>;
  remove(project: string, req: { name: string }): Promise<ProjectSecretRemoveResponse>;
}

/** Runs the child with the given argv and environment, its stdio inherited, and resolves its exit code. */
export type RunChild = (argv: string[], env: Record<string, string | undefined>) => Promise<number>;

export interface EnvRun {
  args: string[];
  flags: { project?: string | undefined; version?: string | undefined };
  mode: Mode;
  backend: EnvBackend;
}

const SUBS = "list|get|set|rotate|rm|run";

/** The real spawn: stdio inherited, so the child talks to the terminal (or the caller's pipes) directly. */
export const spawnChild: RunChild = async (argv, env) => {
  const proc = Bun.spawn({ cmd: argv, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  return await proc.exited;
};

/** The child runner `ob env run` uses. A test swaps `runChild` and restores it. */
export const envSeams: { runChild: RunChild } = { runChild: spawnChild };

/**
 * Names `env run` never sets in a child: they change what the child runs or loads (PATH, the loader, shell
 * startup and exported functions, an interpreter's module path or startup options, the command git runs for
 * ssh or its helpers), whose home it is, or where ob itself points. A project member could
 * otherwise run code on another member's machine through a secret's name.
 */
const RUN_DENIED = new RegExp(
  "^(" +
    [
      "PATH", "HOME", "NODE_OPTIONS", "BASH_ENV", "ENV", "PS4", "SHELLOPTS", "IFS", "PROMPT_COMMAND", "ZDOTDIR",
      "PYTHONPATH", "PYTHONSTARTUP", "PERL5LIB", "PERL5OPT", "RUBYOPT", "RUBYLIB", "JAVA_TOOL_OPTIONS",
      "GIT_SSH_COMMAND", "GIT_EXEC_PATH",
      "LD_.*", "DYLD_.*", "BASH_FUNC_.*", "OB_.*", "OMNISLASH_.*",
    ].join("|") +
    ")$",
);
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The value as piped: one trailing newline (what `echo` and most pipes add) is dropped, nothing else. */
async function stdinValue(sub: string): Promise<string> {
  const value = (await Bun.stdin.text()).replace(/\r?\n$/, "");
  if (!value.trim()) throw new UsageError(`env ${sub}: no value on stdin (pipe the value in, e.g. \`pbpaste | ob env ${sub} <name> --project <p>\`)`);
  return value;
}

function parseVersion(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new UsageError(`env get --version must be a positive integer, not '${raw}'`);
  return Number(raw);
}

/** Runs one `ob env` invocation and returns the exit code it owes beyond 0 (the child's, for `run`). */
export async function runEnv(r: EnvRun): Promise<number | undefined> {
  const sub = r.args[0];
  if (sub === undefined || !SUBS.split("|").includes(sub)) throw new UsageError(`unknown env subcommand '${sub ?? ""}' (${SUBS})`);
  const project = r.flags.project;
  if (!project) throw new UsageError(`env ${sub} requires --project <p>`);
  const name = r.args[1];
  if (sub !== "run" && sub !== "list" && r.args.length > 2) {
    const hint = sub === "set" || sub === "rotate" ? " (the value is read from stdin, never argv)" : "";
    throw new UsageError(`env ${sub} takes one <name>, got '${r.args.slice(1).join(" ")}'${hint}`);
  }
  if (sub === "list" && r.args.length > 1) throw new UsageError(`env list takes no arguments, got '${r.args.slice(1).join(" ")}'`);
  const needName = (): string => {
    if (!name) throw new UsageError(`env ${sub} requires a <name>${sub === "set" || sub === "rotate" ? " (value is read from stdin)" : ""}`);
    return name;
  };

  if (sub === "list") {
    const res = await r.backend.list(project);
    if (r.mode === "json") print(JSON.stringify(res, null, 2));
    else if (r.mode === "quiet") print(res.secrets.map((s) => s.name).join("\n"));
    else if (res.secrets.length === 0) print(`(no secrets in ${res.project}: \`ob env set <name> --project ${res.project}\`)`);
    else print(res.secrets.map((s) => `${s.name}\tv${s.version}\t${s.created_by}\t${s.created_at}`).join("\n"));
    return undefined;
  }

  if (sub === "get") {
    const n = needName();
    const version = parseVersion(r.flags.version);
    const res = await r.backend.read(project, version === undefined ? { name: n } : { name: n, version });
    // Verbatim, as `ob secret get` prints it: no renderer, no --json envelope, nothing else on stdout.
    printRaw(`${res.value}\n`);
    return undefined;
  }

  if (sub === "set" || sub === "rotate") {
    const n = needName();
    const value = await stdinValue(sub);
    const res = sub === "set" ? await r.backend.set(project, { name: n, value }) : await r.backend.rotate(project, { name: n, value });
    if (r.mode === "json") print(JSON.stringify(res, null, 2));
    else if (r.mode !== "quiet") {
      print(sub === "set" ? `set \`${res.name}\` v${res.version} in ${res.project}` : `rotated \`${res.name}\` to v${res.version} in ${res.project}`);
    }
    return undefined;
  }

  if (sub === "rm") {
    const n = needName();
    const res = await r.backend.remove(project, { name: n });
    if (r.mode === "json") print(JSON.stringify(res, null, 2));
    else if (r.mode !== "quiet") print(`removed \`${res.name}\` (${res.removed} version${res.removed === 1 ? "" : "s"}) from ${res.project}`);
    return undefined;
  }

  // run: everything after `run` is the child's argv (parseArgs puts the tokens after `--` there).
  const argv = r.args.slice(1);
  if (argv.length === 0) throw new UsageError("env run requires a command: ob env run --project <p> -- <cmd> [args...]");
  const listed = await r.backend.list(project);
  const refused = listed.secrets.map((s) => s.name).filter((n) => !ENV_NAME.test(n) || RUN_DENIED.test(n));
  if (refused.length > 0) {
    throw new AppError(
      `env run refuses to set ${refused.join(", ")} in the child's environment: these names change what a process runs or loads. Rename the secret (\`ob env rm\`, then \`ob env set\` under another name).`,
    );
  }
  const secrets: Record<string, string> = {};
  // One read per name, so each one is an audited read like any other. Nothing is written or cached.
  for (const s of listed.secrets) secrets[s.name] = (await r.backend.read(project, { name: s.name })).value;
  return await envSeams.runChild(argv, { ...process.env, ...secrets });
}

/** The local backend: the API's own handlers against this machine's store, as the admin token would be. */
export function localEnvBackend(ctx: Pick<Ctx, "store">): EnvBackend {
  const actor = "admin";
  return {
    list: (project) => projectSecretsList(ctx.store, project),
    read: (project, req) => projectSecretRead(ctx.store, project, { ...req, actor }),
    set: (project, req) => projectSecretSet(ctx.store, project, { ...req, actor }),
    rotate: (project, req) => projectSecretRotate(ctx.store, project, { ...req, actor }),
    remove: (project, req) => projectSecretRemove(ctx.store, project, { ...req, actor }),
  };
}

export async function cmdEnv(ctx: Ctx): Promise<void> {
  const code = await runEnv({ args: ctx.args, flags: ctx.flags, mode: ctx.mode, backend: localEnvBackend(ctx) });
  if (code !== undefined && code !== 0) ctx.exit = code;
}
