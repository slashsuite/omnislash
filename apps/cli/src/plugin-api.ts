// OS-290: the contract a command plugin is written against.
//
// A command plugin is a local TypeScript module the user lists in `~/.config/ob/plugins.json` (see
// command-plugins.ts). Its default export registers commands, with their help and flags, into `ob`. It is
// local code the user chose to run: ob does not sandbox, sign or check it beyond the shape below.
//
// Not the opencode runtime plugins (`OB_PLUGINS` in repo-private.ts): those are wired into a project's
// `.opencode/`; these add `ob` commands.
import type { ApiCtx } from "./api/client-handlers.ts";
import type { Ctx } from "./ctx.ts";
import type { CommandHelp } from "./help.ts";

export type { ApiCtx, Ctx };
/** Throw a UsageError for exit 2 (usage), anything else for exit 1, exactly like a core handler. */
export { AppError, UsageError } from "./errors.ts";

/** Print like a core command. printRaw goes through ob's output queue, which ob drains before it exits. */
export { print, printRaw, warn } from "./output.ts";
/** Wrap an apiRequest in this to make a 400 from the server a UsageError (exit 2), as core handlers do. */
export { usageOn400 } from "./api/client.ts";

/** The HTTP methods apiRequest sends. */
export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Call one of the plugin's own server routes through `ctx.client` and return the parsed JSON answer.
 * `route` starts with "/" and is the path after the API prefix, query string included (`/things?limit=5`).
 * Uses the client's base, token, retry and error handling; `redact` lists credential values in `body` to
 * scrub from any error message. A 400 is an ApiError (exit 1) unless the call is wrapped in usageOn400.
 */
export function apiRequest<T>(ctx: ApiCtx, method: ApiMethod, route: string, body?: unknown, redact?: readonly string[]): Promise<T> {
  return ctx.client.request<T>(method, route, body, redact);
}

/** Download one of the plugin's own routes to `dest` (written whole, mode 0600) and return the byte count. */
export function apiDownload(ctx: ApiCtx, route: string, dest: string): Promise<number> {
  return ctx.client.downloadTo(route, dest);
}

/** The one plugin API version this ob loads. A module with another `apiVersion` is skipped with a warning. */
export const COMMAND_PLUGIN_API_VERSION = 1;

/** A flag a plugin command reads. Merged into ob's parse table for the run that loads the plugin. */
export interface PluginFlag {
  type: "string" | "boolean";
  /** One letter, `-x`. Refused when a core or earlier plugin flag already uses the letter. */
  short?: string;
  multiple?: boolean;
}

/** A command's help, the same entry a core command has, minus the section (plugins get their own group). */
export type PluginCommandHelp = Omit<CommandHelp, "section">;

export interface PluginCommand {
  /**
   * The core handler signature, so a core command can move into a plugin unchanged. With no API base the
   * ctx is the normal local one. With an API base (`OMNISLASH_API`) and no `apiHandler`, the command still
   * runs on this machine, never on the server, and `ctx.db` and `ctx.store` refuse by name, as for a
   * local-only core command.
   */
  handler: (ctx: Ctx) => void | Promise<void>;
  /**
   * Optional. With an API base, ob runs this instead of `handler`, with a real API client in `ctx.client`
   * (its typed methods reach the server), exactly as a core command's API handler runs.
   */
  apiHandler?: (ctx: ApiCtx) => void | Promise<void>;
  help: PluginCommandHelp;
  flags?: Record<string, PluginFlag>;
}

export interface CommandPlugin {
  apiVersion: 1;
  /** Shown as the help heading `Plugin: <name>`. */
  name: string;
  commands: Record<string, PluginCommand>;
}

/** Identity, for typing: `export default definePlugin({ apiVersion: 1, name, commands })`. */
export function definePlugin(plugin: CommandPlugin): CommandPlugin {
  return plugin;
}

/** A plugin flag's value, in a handler or an apiHandler. `ctx.flags` is typed for the core flags only, so plugin flags are read through this. */
export function pluginFlag(ctx: Ctx | ApiCtx, name: string): string | boolean | string[] | undefined {
  return (ctx.flags as Record<string, string | boolean | string[] | undefined>)[name];
}
