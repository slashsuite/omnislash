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

/** A plugin flag's value. `ctx.flags` is typed for the core flags only, so plugin flags are read through this. */
export function pluginFlag(ctx: Ctx, name: string): string | boolean | string[] | undefined {
  return (ctx.flags as Record<string, string | boolean | string[] | undefined>)[name];
}
