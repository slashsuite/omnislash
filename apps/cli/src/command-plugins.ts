// OS-290: the command plugin loader.
//
// `plugins.json` lists module paths; each module's default export (plugin-api.ts) adds commands to `ob`.
// Loading is lazy and run() decides when: a core command never imports a plugin. Every problem here is a
// warning on stderr naming the plugin path, and the plugin, or just the one command, is skipped. Nothing in
// this file changes an exit code: a command only a broken plugin would have provided is `unknown command`.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { COMMAND_PLUGIN_API_VERSION, type PluginCommand, type PluginCommandHelp, type PluginFlag } from "./plugin-api.ts";
import type { Ctx } from "./ctx.ts";
import type { ApiCtx } from "./api/client-handlers.ts";
import { normalizeBase } from "./api/config.ts";

const COMMAND_PLUGINS_FILE_ENV = "OB_PLUGINS_FILE";

/** `OB_PLUGINS_FILE`, else `~/.config/ob/plugins.json` (XDG_CONFIG_HOME honoured). Pure. */
export function commandPluginsPath(env: Record<string, string | undefined> = process.env): string {
  const explicit = env[COMMAND_PLUGINS_FILE_ENV]?.trim();
  if (explicit) return resolve(explicit.startsWith("~/") ? join(env.HOME?.trim() || homedir(), explicit.slice(2)) : explicit);
  const base = env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".config");
  return join(base, "ob", "plugins.json");
}

/**
 * Commands that left core for a bundled plugin, by word, to the plugin's path in this repo. A word here that
 * no loaded plugin claims gets the line that turns it on, not `unknown command`.
 */
const MOVED_TO_PLUGIN: Readonly<Record<string, string>> = {
  slack: "apps/cli/command-plugins/slack/plugin.ts",
  whatsapp: "apps/cli/command-plugins/whatsapp/plugin.ts",
  gmail: "apps/cli/command-plugins/google/plugin.ts",
  cal: "apps/cli/command-plugins/google/plugin.ts",
  agenda: "apps/cli/command-plugins/google/plugin.ts",
  google: "apps/cli/command-plugins/google/plugin.ts",
};

/**
 * True when this module runs from a checkout on disk. A compiled binary reports a directory inside Bun's
 * virtual file system (`/$bunfs/...`), which no plugin path can be joined to.
 */
function runsFromCheckout(moduleDir: string): boolean {
  return !moduleDir.startsWith("/$bunfs") && existsSync(moduleDir);
}

/**
 * For a command that moved to a bundled plugin: the stderr line saying how to enable it. Null otherwise.
 * From a checkout it names the plugin file there; a compiled binary has no checkout, so it names the
 * plugin's path in the OmniSlash repo instead of a path that does not exist.
 */
export function movedCommandHint(
  word: string,
  env: Record<string, string | undefined> = process.env,
  moduleDir: string = import.meta.dir,
): string | null {
  if (!Object.hasOwn(MOVED_TO_PLUGIN, word)) return null;
  const rel = MOVED_TO_PLUGIN[word]!;
  const file = commandPluginsPath(env);
  if (!runsFromCheckout(moduleDir)) {
    return `ob: ${word} is a command plugin now; add its plugin (${rel} in an OmniSlash checkout) to ${file} to use it`;
  }
  // This file is apps/cli/src/command-plugins.ts, so the repo root is three levels up.
  return `ob: ${word} is a command plugin now; add ${join(resolve(moduleDir, "..", "..", ".."), rel)} to ${file} to use it`;
}

interface LoadedPluginCommand {
  plugin: string;
  path: string;
  handler: (ctx: Ctx) => void | Promise<void>;
  apiHandler: ((ctx: ApiCtx) => void | Promise<void>) | undefined;
  help: PluginCommandHelp;
  /** The API base its plugins.json entry names; unset means the one API base every other command uses. */
  api?: string;
}

export interface CommandPluginRegistry {
  commands: Map<string, LoadedPluginCommand>;
  /** The plugin flags to merge into the parse table for this run (shared core flags are not repeated). */
  flags: Record<string, PluginFlag>;
  /** In plugins.json order, for the help groups. Plugins that added no command are left out. */
  groups: { name: string; commands: { name: string; summary: string }[] }[];
}

export function emptyCommandPlugins(): CommandPluginRegistry {
  return { commands: new Map(), flags: {}, groups: [] };
}

interface LoadOptions {
  /** Command names a plugin may not take (core HANDLERS, plus `help`). Core wins. */
  reserved: (name: string) => boolean;
  coreFlags: Readonly<Record<string, Readonly<PluginFlag>>>;
  env?: Record<string, string | undefined>;
  warn?: (message: string) => void;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sameFlag(a: Readonly<PluginFlag>, b: Readonly<PluginFlag>): boolean {
  return a.type === b.type && a.short === b.short && Boolean(a.multiple) === Boolean(b.multiple);
}

function describeFlag(f: Readonly<PluginFlag>): string {
  return `${f.type}${f.short ? ` -${f.short}` : ""}${f.multiple ? " multiple" : ""}`;
}

/** Why this command's flags cannot join the table, or null when they can. `table` is core plus accepted plugin flags. */
function flagProblem(flags: unknown, table: Readonly<Record<string, Readonly<PluginFlag>>>): string | null {
  if (flags === undefined) return null;
  if (!isRecord(flags)) return "its flags are not an object";
  /** Short letters this command's own new flags take, so two of them cannot share one. */
  const ownShorts = new Map<string, string>();
  for (const [name, raw] of Object.entries(flags)) {
    if (!isRecord(raw) || (raw.type !== "string" && raw.type !== "boolean")) {
      return `flag --${name} has no type "string" or "boolean"`;
    }
    if (raw.short !== undefined && (typeof raw.short !== "string" || raw.short.length !== 1)) {
      return `flag --${name} has a short that is not one letter`;
    }
    if (raw.multiple !== undefined && typeof raw.multiple !== "boolean") return `flag --${name} has a non-boolean multiple`;
    const spec = raw as unknown as PluginFlag;
    const existing = Object.hasOwn(table, name) ? table[name] : undefined;
    if (existing) {
      if (!sameFlag(existing, spec)) {
        return `flag --${name} (${describeFlag(spec)}) clashes with the existing --${name} (${describeFlag(existing)})`;
      }
      continue;
    }
    if (spec.short) {
      const taken = Object.entries(table).find(([, f]) => f.short === spec.short)?.[0] ?? ownShorts.get(spec.short);
      if (taken) return `flag --${name} wants -${spec.short}, which is already --${taken}`;
      ownShorts.set(spec.short, name);
    }
  }
  return null;
}

function helpProblem(help: unknown): string | null {
  if (!isRecord(help)) return "it has no help";
  if (typeof help.summary !== "string") return "its help has no summary";
  if (!Array.isArray(help.usage) || help.usage.some((u) => typeof u !== "string")) return "its help usage is not a list of strings";
  return null;
}

/** One plugins.json entry: the module path, and the API base its commands go to when the entry names one. */
interface PluginEntry {
  path: string;
  api?: string;
}

function readPluginList(file: string, warn: (m: string) => void): PluginEntry[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    // No file is the normal case: no plugins, and nothing to say.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    warn(`warning: command plugins file ${file} could not be read (${(err as Error).message}); no command plugins loaded`);
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    warn(`warning: command plugins file ${file} is not valid JSON (${(err as Error).message}); no command plugins loaded`);
    return [];
  }
  const list = isRecord(parsed) ? parsed.plugins : undefined;
  if (!Array.isArray(list)) {
    warn(`warning: command plugins file ${file} needs {"plugins": ["/abs/path/plugin.ts", ...]}; no command plugins loaded`);
    return [];
  }
  const entries: PluginEntry[] = [];
  list.forEach((raw: unknown, i) => {
    const skip = (why: string) => warn(`warning: command plugins file ${file}: plugins[${i}] ${why}; skipped`);
    // A relative path is read against the file's own directory, never the caller's cwd.
    if (typeof raw === "string") {
      entries.push({ path: resolve(dirname(file), raw) });
      return;
    }
    if (!isRecord(raw) || typeof raw.path !== "string") {
      skip(`needs a path string or {"path": "...", "api": "https://..."}`);
      return;
    }
    if (raw.api === undefined) {
      entries.push({ path: resolve(dirname(file), raw.path) });
      return;
    }
    if (typeof raw.api !== "string") {
      skip("has an api that is not a string");
      return;
    }
    try {
      entries.push({ path: resolve(dirname(file), raw.path), api: normalizeBase(raw.api, "its api") });
    } catch (err) {
      skip((err as Error).message.split("\n")[0]!);
    }
  });
  return entries;
}

/** Import every listed plugin and register what is valid. Never throws. */
export async function loadCommandPlugins(options: LoadOptions): Promise<CommandPluginRegistry> {
  const warn = options.warn ?? ((m: string) => process.stderr.write(`${m}\n`));
  const registry = emptyCommandPlugins();
  const entries = readPluginList(commandPluginsPath(options.env), warn);
  const table: Record<string, Readonly<PluginFlag>> = { ...options.coreFlags };

  for (const { path, api } of entries) {
    const say = (m: string) => warn(`warning: command plugin ${path}: ${m}`);
    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
    } catch (err) {
      say(`failed to import (${(err as Error).message}); skipped`);
      continue;
    }
    const plugin = mod.default;
    if (!isRecord(plugin)) {
      say("has no default export; skipped");
      continue;
    }
    if (plugin.apiVersion !== COMMAND_PLUGIN_API_VERSION) {
      say(`apiVersion ${String(plugin.apiVersion)} is not supported (this ob loads ${COMMAND_PLUGIN_API_VERSION}); skipped`);
      continue;
    }
    if (typeof plugin.name !== "string" || plugin.name.trim() === "") {
      say("has no name; skipped");
      continue;
    }
    if (!isRecord(plugin.commands)) {
      say("has no commands object; skipped");
      continue;
    }
    const name = plugin.name.trim();
    const group: CommandPluginRegistry["groups"][number] = { name, commands: [] };
    for (const [cmd, raw] of Object.entries(plugin.commands)) {
      const skip = (why: string) => say(`command '${cmd}' skipped: ${why}`);
      if (cmd === "" || cmd.startsWith("-") || /\s/.test(cmd)) {
        skip("not a usable command name");
        continue;
      }
      if (options.reserved(cmd)) {
        skip("it is a core command or help topic");
        continue;
      }
      const earlier = registry.commands.get(cmd);
      if (earlier) {
        skip(`plugin ${earlier.path} already provides it`);
        continue;
      }
      if (!isRecord(raw) || typeof raw.handler !== "function") {
        skip("it has no handler function");
        continue;
      }
      if (raw.apiHandler !== undefined && typeof raw.apiHandler !== "function") {
        skip("its apiHandler is not a function");
        continue;
      }
      const helpWhy = helpProblem(raw.help);
      if (helpWhy) {
        skip(helpWhy);
        continue;
      }
      const flagWhy = flagProblem(raw.flags, table);
      if (flagWhy) {
        skip(flagWhy);
        continue;
      }
      const command = raw as unknown as PluginCommand;
      for (const [flag, spec] of Object.entries(command.flags ?? {})) {
        if (Object.hasOwn(table, flag)) continue;
        const copy: PluginFlag = { type: spec.type };
        if (spec.short) copy.short = spec.short;
        if (spec.multiple) copy.multiple = true;
        table[flag] = copy;
        registry.flags[flag] = copy;
      }
      registry.commands.set(cmd, { plugin: name, path, handler: command.handler, apiHandler: command.apiHandler, help: command.help, ...(api ? { api } : {}) });
      group.commands.push({ name: cmd, summary: command.help.summary });
    }
    if (group.commands.length > 0) registry.groups.push(group);
  }
  return registry;
}
