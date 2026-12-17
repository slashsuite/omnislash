import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Ctx } from "../ctx.ts";
import { checkoutCandidates, teamFolders } from "../dev-folders.ts";
import { UsageError } from "../errors.ts";
import { print } from "../output.ts";
import { machineConfigIo } from "../model-routes-io.ts";

// -----------------------------------------------------------------------------
// `ob skills doctor [--fix]` (OS-182): the links in ~/.claude/skills drift. Every `ob-*` link pointed at the
// omnibus checkout while the skill moved on in omnislash, so a review leg ran an old review-leg.ts that read
// `antigravity:gemini-4-neon` as a Claude model and failed on every run. This lists each link into an
// omnibus or omnislash checkout and whether omnislash's copy is the same. `--fix` repoints a link that
// differs at the omnislash copy, only when omnislash's last commit on that skill is the newer one.
// It never deletes or writes anything but those links, flat provider links and the Antigravity entry below.
// -----------------------------------------------------------------------------

type SkillState = "same" | "differs" | "omnibus-only";

interface SkillLink {
  name: string;
  /** The link's target as it resolves. */
  target: string;
  state: SkillState;
  /** The omnislash copy the link is compared against (null when omnibus-only). */
  omnislash: string | null;
  /** For `differs`: which checkout's last commit on the skill is newer, or `unknown` when git cannot say. */
  newer?: "omnislash" | "omnibus" | "unknown";
  /** Set by `--fix`: the link now points at the omnislash copy. */
  fixed?: boolean;
}

interface Checkouts {
  omnibus: string;
  omnislash: string;
}

/**
 * The two checkouts: the `repo_checkouts` setting (what `ob spinoff` resolves a repo with), else
 * the one in a team folder, else `$HOME/dev/<name>`. On an API client the setting is read over the API. A
 * read that fails says so on stderr and falls back.
 */
async function skillCheckouts(ctx: Ctx, home: string): Promise<Checkouts> {
  let map: Record<string, string> = {};
  try {
    const raw = await (await machineConfigIo(ctx.store ?? ctx.db)).get("repo_checkouts");
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object") map = parsed as Record<string, string>;
  } catch (e) {
    console.error(`skills: could not read repo_checkouts (${(e as Error).message}); using ~/dev`);
  }
  const teams = teamFolders(home);
  const pick = (name: string): string => {
    const candidates = checkoutCandidates(name, home, teams);
    return [map[name], ...candidates].find((p) => p && existsSync(join(p, ".git"))) ?? candidates.at(-1)!;
  };
  const personal = pick("personal");
  const priv = existsSync(join(personal, ".git")) ? personal : pick("omnibus");
  return { omnibus: priv, omnislash: pick("omnislash") };
}

/** The real path; for a path that does not exist (a dangling link's target), its deepest existing ancestor's real path plus the rest. */
function canonical(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    return parent === abs ? abs : join(canonical(parent), basename(abs));
  }
}

/** `path` relative to `root` when it sits inside it, else null. */
function inside(root: string, path: string): string | null {
  const rel = relative(root, path);
  return rel === "" || rel.startsWith("..") || rel.startsWith(sep) ? null : rel;
}

/** Every entry under `path` (or `path` itself), as relative path -> bytes; a symlink is its link text, never followed. */
function contents(path: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (abs: string, rel: string) => {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
      out.set(rel, Buffer.from(`symlink:${readlinkSync(abs)}`));
    } else if (st.isDirectory()) {
      for (const entry of readdirSync(abs).sort()) walk(join(abs, entry), rel ? `${rel}/${entry}` : entry);
    } else if (st.isFile()) {
      out.set(rel, readFileSync(abs));
    }
  };
  walk(path, "");
  return out;
}

function sameContents(a: string, b: string): boolean {
  const ca = contents(a);
  const cb = contents(b);
  if (ca.size !== cb.size) return false;
  for (const [rel, bytes] of ca) {
    const other = cb.get(rel);
    if (!other || !bytes.equals(other)) return false;
  }
  return true;
}

/** Unix seconds of the last commit touching `rel` in `repo`, or null when git has none. */
function lastCommitTime(repo: string, rel: string): number | null {
  const r = Bun.spawnSync(["git", "-C", repo, "log", "-1", "--format=%ct", "--", rel], { stdout: "pipe", stderr: "ignore" });
  if (r.exitCode !== 0) return null;
  const n = Number(r.stdout.toString().trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Read every link in `<home>/.claude/skills` into an omnibus or omnislash checkout. Reads only. */
function inspectSkillLinks(home: string, checkouts: Checkouts): SkillLink[] {
  const dir = join(home, ".claude", "skills");
  if (!existsSync(dir)) return [];
  const omnibus = canonical(checkouts.omnibus);
  const omnislash = canonical(checkouts.omnislash);
  const out: SkillLink[] = [];
  for (const name of readdirSync(dir).sort()) {
    const linkPath = join(dir, name);
    if (!lstatSync(linkPath).isSymbolicLink()) continue;
    const target = canonical(resolve(dir, readlinkSync(linkPath)));
    const inSlash = inside(omnislash, target);
    if (inSlash !== null) {
      // The provider summary reports stale same-name links. Keep unrelated aliases visible.
      if (inSlash === join("skills", name)) {
        if (!statSync(target, { throwIfNoEntry: false })?.isDirectory()) continue;
        if (!statSync(join(target, "SKILL.md"), { throwIfNoEntry: false })?.isFile()) continue;
      }
      // Already the omnislash copy.
      out.push({ name, target, state: "same", omnislash: target });
      continue;
    }
    const inBus = inside(omnibus, target);
    if (inBus === null) continue;
    const copy = join(omnislash, inBus);
    if (!existsSync(copy)) {
      out.push({ name, target, state: "omnibus-only", omnislash: null });
      continue;
    }
    // A dangling link (the skill left omnibus) has no omnibus copy to be newer, so the omnislash one is.
    if (!existsSync(target)) {
      out.push({ name, target, state: "differs", omnislash: copy, newer: "omnislash" });
      continue;
    }
    if (sameContents(target, copy)) {
      out.push({ name, target, state: "same", omnislash: copy });
      continue;
    }
    const slashAt = lastCommitTime(omnislash, inBus);
    const busAt = lastCommitTime(omnibus, inBus);
    const newer = slashAt === null || busAt === null || slashAt === busAt ? "unknown" : slashAt > busAt ? "omnislash" : "omnibus";
    out.push({ name, target, state: "differs", omnislash: copy, newer });
  }
  return out;
}

/** Repoint each `differs` link whose omnislash copy is newer. Touches nothing else. */
function fixSkillLinks(home: string, links: SkillLink[]): SkillLink[] {
  const dir = join(home, ".claude", "skills");
  return links.map((l) => {
    if (l.state !== "differs" || l.newer !== "omnislash" || !l.omnislash) return l;
    const linkPath = join(dir, l.name);
    unlinkSync(linkPath);
    symlinkSync(l.omnislash, linkPath);
    return { ...l, fixed: true };
  });
}

// -----------------------------------------------------------------------------
// Antigravity (agy) loads no skill from ~/.claude/skills. Its global customization root is ~/.gemini/config/, and a
// ~/.gemini/config/skills.json whose `entries` name a folder makes agy scan that folder one level deep for
// <name>/SKILL.md. One entry pointing at omnislash's skills folder gives agy every ob skill with no copies. agy honours
// `disable-model-invocation: true` (its own built-in skills carry it), so the role skills start only as /<name>.
// -----------------------------------------------------------------------------

type AgyState = "linked" | "missing" | "unlinked" | "unreadable" | "no-agy" | "no-checkout";

interface AgyEntry {
  /** ~/.gemini/config/skills.json */
  config: string;
  /** The folder the entry should name: omnislash's skills folder. */
  skills: string;
  state: AgyState;
  /** Set by `--fix`: the entry was written. */
  fixed?: boolean;
  /** For `unreadable`: why. */
  error?: string;
}

/** The parsed skills.json, or an error. A missing file reads as null. */
function readAgyConfig(config: string): { json: Record<string, unknown> | null; error?: string } {
  if (!existsSync(config)) return { json: null };
  try {
    const parsed = JSON.parse(readFileSync(config, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { json: null, error: "not a JSON object" };
    const entries = (parsed as Record<string, unknown>).entries;
    if (entries !== undefined && !Array.isArray(entries)) return { json: null, error: "entries is not an array" };
    return { json: parsed as Record<string, unknown> };
  } catch (e) {
    return { json: null, error: (e as Error).message };
  }
}

/** An entry `path` as agy resolves it: `~/` from home; a relative path has no fixed root globally, so it never matches. */
function agyPath(home: string, path: string): string | null {
  if (path.startsWith("~/")) return canonical(join(home, path.slice(2)));
  if (path.startsWith("/")) return canonical(path);
  return null;
}

function inspectAgy(home: string, checkouts: Checkouts): AgyEntry {
  const root = join(home, ".gemini");
  const config = join(root, "config", "skills.json");
  const skills = join(canonical(checkouts.omnislash), "skills");
  if (!existsSync(root)) return { config, skills, state: "no-agy" };
  if (!existsSync(skills)) return { config, skills, state: "no-checkout" };
  const { json, error } = readAgyConfig(config);
  if (error) return { config, skills, state: "unreadable", error };
  if (!json) return { config, skills, state: "missing" };
  const entries = (json.entries ?? []) as unknown[];
  const linked = entries.some((e) => {
    if (!e || typeof e !== "object") return false;
    const { path } = e as { path?: unknown };
    return typeof path === "string" && agyPath(home, path) === skills;
  });
  return { config, skills, state: linked ? "linked" : "unlinked" };
}

/** Write the entry for a `missing` or `unlinked` config, keeping every other key and entry. */
function fixAgy(entry: AgyEntry): AgyEntry {
  if (entry.state !== "missing" && entry.state !== "unlinked") return entry;
  const read = readAgyConfig(entry.config);
  if (read.error) return { ...entry, state: "unreadable", error: read.error };
  const json = read.json ?? {};
  const entries = Array.isArray(json.entries) ? json.entries : [];
  const next = { ...json, entries: [...entries, { path: entry.skills }] };
  mkdirSync(dirname(entry.config), { recursive: true });
  writeFileSync(entry.config, `${JSON.stringify(next, null, 2)}\n`);
  return { ...entry, state: "linked", fixed: true };
}

function renderAgy(a: AgyEntry, fix: boolean): string {
  const base = `antigravity ${a.config} ${a.state}`;
  if (a.fixed) return `${base} (wrote an entry for ${a.skills})`;
  if (a.state === "linked") return `${base} (${a.skills})`;
  if (a.state === "no-agy") return `${base} (no ~/.gemini; left as is)`;
  if (a.state === "no-checkout") return `${base} (no ${a.skills}; left as is)`;
  if (a.state === "unreadable") return `${base} (${a.error}; left as is)`;
  return fix ? base : `${base} (--fix adds an entry for ${a.skills})`;
}

function renderSkillLinks(links: SkillLink[], fix: boolean): string {
  if (links.length === 0) return "no skill links into omnibus or omnislash";
  return links
    .map((l) => {
      const base = `${l.name} ${l.target} ${l.state}`;
      if (l.state !== "differs") return base;
      if (l.fixed) return `${base} (omnislash newer; repointed to ${l.omnislash})`;
      const why = l.newer === "unknown" ? "newer side unknown" : `${l.newer} newer`;
      return fix ? `${base} (${why}; left as is)` : `${base} (${why})`;
    })
    .join("\n");
}

// T3 asks Codex for skills/list. Its antigravityUserSkillDirectories scans
// config/skills and antigravity-cli/skills, deduplicating by skill name.
// .agents/skills is project-scoped for Antigravity.
function providerLinks(provider: "claude" | "codex" | "antigravity", root: string, checkouts: Checkouts, fix: boolean) {
  const skills = join(canonical(checkouts.omnislash), "skills");
  const omnibus = canonical(checkouts.omnibus);
  const link = provider === "antigravity" ? join(root, "config", "skills") : join(root, "skills");
  const names: string[] = [];
  const pending: string[] = [];
  const conflicts: string[] = [];
  const result = (state: string, detail: string) => ({ link, skills, state, detail, names, pending, conflicts });
  try {
    if (!existsSync(root) && provider === "claude") return result("no-claude", "start Claude first");
    if (!existsSync(root)) return provider === "codex" ? result("no-codex", "start Codex first") : result("no-agy", "start Antigravity first");
    if (!statSync(skills, { throwIfNoEntry: false })?.isDirectory()) return result("no-checkout", `no ${skills}`);
    // An older checkout may have the Claude flag alone. Codex needs its own policy.
    for (const name of readdirSync(skills).sort()) {
      if (!statSync(join(skills, name), { throwIfNoEntry: false })?.isDirectory()) continue;
      const file = join(skills, name, "SKILL.md");
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      names.push(name);
      if (provider !== "codex") continue;
      const header = readFileSync(file, "utf8").split(/^---\s*$/m)[1];
      if (!header || !/^disable-model-invocation:\s*true\s*$/m.test(header)) continue;
      const yaml = join(skills, name, "agents", "openai.yaml");
      const metadata = existsSync(yaml) ? Bun.YAML.parse(readFileSync(yaml, "utf8")) as { policy?: { allow_implicit_invocation?: boolean } } : null;
      if (metadata?.policy?.allow_implicit_invocation !== false) return result("missing-policy", `update ${name} in ${skills}`);
    }
    const entries = existsSync(link) ? readdirSync(link) : [];
    for (const name of names) {
      const path = join(link, name);
      const target = join(skills, name);
      const existing = lstatSync(path, { throwIfNoEntry: false });
      if (existing) {
        if (existing.isSymbolicLink()) {
          const actual = canonical(resolve(link, readlinkSync(path)));
          if (provider === "claude" && inside(omnibus, actual) !== null) continue;
          if (actual === canonical(target)) continue;
        }
        conflicts.push(name);
      } else if (fix) {
        mkdirSync(link, { recursive: true });
        symlinkSync(target, path, "dir");
      } else pending.push(name);
    }
    // Only retire links owned by this checkout, including dangling targets.
    for (const name of entries) {
      if (names.includes(name)) continue;
      const path = join(link, name);
      if (!lstatSync(path).isSymbolicLink()) continue;
      const target = canonical(resolve(link, readlinkSync(path)));
      if (provider === "claude" && inside(omnibus, target) !== null) continue;
      const legacy = provider === "codex" && name === "omnislash" && target === skills;
      if (!legacy && target !== join(skills, name)) continue;
      if (fix) unlinkSync(path);
      else pending.push(name);
    }
    if (conflicts.length) return result("conflict", `left as is: ${conflicts.join(", ")}`);
    if (pending.length) return result("drift", `--fix reconciles ${pending.join(", ")}`);
    if (!names.length) return result("no-skills", `no skills in ${skills}`);
    return result("linked", names.join(", "));
  } catch (error) {
    return result("error", (error as Error).message);
  }
}

export async function cmdSkills(ctx: Ctx): Promise<void> {
  const sub = ctx.args[0];
  if (sub === "doctor" && ctx.args.length > 1) throw new UsageError(`skills doctor takes no arguments (got '${ctx.args[1]}')`);
  if (sub !== "doctor") throw new UsageError(sub ? `unknown skills subcommand '${sub}' (doctor)` : "usage: ob skills doctor [--fix]");
  const home = process.env.HOME || homedir();
  if (ctx.flags.fix !== undefined && ctx.flags.fix !== "") throw new UsageError("skills doctor --fix takes no value");
  const fix = ctx.flags.fix !== undefined;
  const checkouts = await skillCheckouts(ctx, home);
  let links = inspectSkillLinks(home, checkouts);
  let antigravity = inspectAgy(home, checkouts);
  if (fix) {
    links = fixSkillLinks(home, links);
    antigravity = fixAgy(antigravity);
  }
  const claude = providerLinks("claude", join(home, ".claude"), checkouts, fix);
  links = links.filter((l) => !claude.conflicts.includes(l.name));
  const codex = providerLinks("codex", process.env.CODEX_HOME || join(home, ".codex"), checkouts, fix);
  const agyLinks = providerLinks("antigravity", join(home, ".gemini"), checkouts, fix);
  if (ctx.mode === "json") print(JSON.stringify({ links, antigravity, claude, codex, agyLinks }, null, 2));
  else {
    const lines = [renderSkillLinks(links, fix)];
    if (claude.state !== "linked" && claude.state !== "no-claude") lines.push(`claude ${claude.link} ${claude.state} (${claude.detail})`);
    lines.push(`codex ${codex.link} ${codex.state} (${codex.detail})`);
    lines.push(`antigravity ${agyLinks.link} ${agyLinks.state} (${agyLinks.detail})`);
    print([...lines, renderAgy(antigravity, fix)].join("\n"));
  }
}

/**
 * `--fix` is a string flag (`ob wiki log --fix <text>`), so a bare `ob skills doctor --fix` would be refused by
 * parseArgs for a missing value. Only when `skills` is the command (the first positional, past any flags and the values
 * of string flags in `flags`) does a bare `--fix` before any `--` become `--fix=`.
 */
export function expandSkillsFixFlag(argv: string[], flags: Record<string, { type: string; short?: string }>): string[] {
  const takesValue = (tok: string): boolean => {
    if (tok.includes("=")) return false;
    if (tok.startsWith("--")) return flags[tok.slice(2)]?.type === "string";
    return Object.values(flags).some((f) => f.type === "string" && f.short === tok.slice(1));
  };
  let i = 0;
  while (i < argv.length && argv[i]!.startsWith("-") && argv[i] !== "--") i += takesValue(argv[i]!) ? 2 : 1;
  if (argv[i] !== "skills") return argv;
  const end = argv.indexOf("--", i);
  return argv.map((a, j) => (j > i && (end < 0 || j < end) && a === "--fix" ? "--fix=" : a));
}
