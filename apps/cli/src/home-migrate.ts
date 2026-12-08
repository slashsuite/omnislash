// OS-215: a machine moved from omnibus keeps its T3 credential and Google OAuth state in ~/.omnibus, while
// OmniSlash reads ~/.omnislash. Decided by Jacobus, 2026-11-25: migrate once. The first `ob` run on such a
// machine copies those files into a new ~/.omnislash and leaves ~/.omnibus as it was; from then on only
// ~/.omnislash is read. A ~/.omnislash that exists in any form (a directory, or the hand-made symlink to
// ~/.omnibus on the desktop that predates this) is never touched.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { API_BASE_FILE_ENV } from "./api/config.ts";
import { checkoutCandidates } from "./dev-folders.ts";
import { REPOS_DIR_FILE_ENV } from "./repo-private.ts";

const OMNISLASH_HOME_DIR = ".omnislash";
const OMNIBUS_HOME_DIR = ".omnibus";

/** What is carried over: the T3 MCP credential and the hosted Google OAuth state. */
const MIGRATED_FILES = ["t3-mcp-credential.json", "google-oauth-state.json"] as const;

function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy the omnibus-era state into a new ~/.omnislash when ~/.omnislash is absent and ~/.omnibus is a
 * directory. Returns the files copied, or null when nothing was migrated (already migrated, another `ob`
 * migrated it first, or nothing to migrate from). The new directory is mode 700 and each copy mode 600.
 *
 * The copy is built in a sibling temp directory and renamed onto ~/.omnislash, so ~/.omnislash only ever
 * appears complete: a failed copy leaves no ~/.omnislash and the next run tries again, and an `ob` started
 * alongside (the drain job) either sees nothing yet or sees every file.
 */
export function migrateOmnibusHome(home: string = homedir()): string[] | null {
  const target = join(home, OMNISLASH_HOME_DIR);
  if (present(target)) return null;
  const source = join(home, OMNIBUS_HOME_DIR);
  if (!existsSync(source) || !statSync(source).isDirectory()) return null;
  const staging = `${target}.tmp-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  try {
    mkdirSync(staging, { mode: 0o700 });
    const copied: string[] = [];
    for (const name of MIGRATED_FILES) {
      const from = join(source, name);
      if (!existsSync(from)) continue;
      const to = join(staging, name);
      copyFileSync(from, to);
      chmodSync(to, 0o600);
      copied.push(name);
    }
    try {
      renameSync(staging, target);
    } catch (err) {
      // Another `ob` renamed its copy into place first: that one is the migration.
      if (present(target)) return null;
      throw err;
    }
    return copied;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** The entry point's call: migrate, say so on stderr, and never stop `ob` over it. */
export function migrateOmnibusHomeOnStartup(home: string = homedir()): void {
  try {
    const copied = migrateOmnibusHome(home);
    if (copied) {
      const what = copied.length > 0 ? copied.join(", ") : "nothing to copy";
      process.stderr.write(`ob: first run here: created ~/${OMNISLASH_HOME_DIR} from ~/${OMNIBUS_HOME_DIR} (${what}); ~/${OMNIBUS_HOME_DIR} is left as it was\n`);
    }
  } catch (err) {
    process.stderr.write(`ob: could not migrate ~/${OMNIBUS_HOME_DIR} into ~/${OMNISLASH_HOME_DIR}: ${(err as Error).message}\n`);
  }
}

// Standalone config: under omnibus's swap, OmniSlash is handed its API base and private repos dir in the
// environment. A machine that runs OmniSlash on its own reads them from ~/.omnislash_api_url and
// ~/.omnislash_repos_dir, so the first run writes those once from what omnibus left: its ~/.omnibus_api_url and
// its repos/ directory. A target that exists in any form is never touched, and nothing here overwrites.

/** Write `content` to `path` mode 600 only if `path` does not exist yet; true when this call created it. */
function createOnce(path: string, content: string): boolean {
  try {
    writeFileSync(path, content, { mode: 0o600, flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  chmodSync(path, 0o600);
  return true;
}

/** One file the standalone migration created, and where its value came from. */
export interface StandaloneFile {
  created: string;
  from: string;
}

/**
 * Create ~/.omnislash_api_url from ~/.omnibus_api_url, and ~/.omnislash_repos_dir pointing at omnibus's repos/
 * (`$OMNIBUS_HOME/repos`, else that of omnibus in a team folder or at ~/dev/omnibus), each only when absent.
 * The repos file is skipped when `OB_REPOS_DIR` is set or that directory does not exist. A file whose path an env var moves elsewhere
 * (`OMNISLASH_API_URL_FILE`, `OMNISLASH_REPOS_DIR_FILE`) is not written: ob would not read it.
 */
export function migrateStandaloneConfig(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): StandaloneFile[] {
  const out: StandaloneFile[] = [];
  if (!env[API_BASE_FILE_ENV]?.trim()) {
    const source = join(home, ".omnibus_api_url");
    const target = join(home, ".omnislash_api_url");
    if (!present(target) && existsSync(source) && statSync(source).isFile()) {
      const base = readFileSync(source, "utf8");
      if (base.trim() && createOnce(target, base)) out.push({ created: "~/.omnislash_api_url", from: "~/.omnibus_api_url" });
    }
  }
  if (!env.OB_REPOS_DIR?.trim() && !env[REPOS_DIR_FILE_ENV]?.trim()) {
    const target = join(home, ".omnislash_repos_dir");
    const omnibusHome = env.OMNIBUS_HOME?.trim();
    // Resolved, so a relative OMNIBUS_HOME is written as the absolute path reposDir() accepts.
    // Looked up only when the file is absent: this runs at every start.
    const checkouts = present(target) ? [] : omnibusHome ? [omnibusHome] : checkoutCandidates("omnibus", home);
    const repos = checkouts.map((dir) => resolve(dir, "repos")).find((dir) => existsSync(dir) && statSync(dir).isDirectory());
    if (repos) {
      if (createOnce(target, `${repos}\n`)) out.push({ created: "~/.omnislash_repos_dir", from: repos.startsWith(`${home}/`) ? `~/${repos.slice(home.length + 1)}` : repos });
    }
  }
  return out;
}

/** The entry point's call for the standalone files: one stderr line per file created, never stopping `ob`. */
export function migrateStandaloneConfigOnStartup(home: string = homedir()): void {
  try {
    for (const f of migrateStandaloneConfig(home)) {
      process.stderr.write(`ob: first run here: created ${f.created} from ${f.from}; the source is left as it was\n`);
    }
  } catch (err) {
    process.stderr.write(`ob: could not write OmniSlash's standalone config: ${(err as Error).message}\n`);
  }
}
