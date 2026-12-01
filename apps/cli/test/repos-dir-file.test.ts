import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// A standalone install reads its API base, token and private repos dir from its own ~/.omnislash_* files, with
// no OMNIBUS_ or OMNISLASH_ env. os.homedir() is fixed for the life of a process, so each case runs in a child
// whose environment is only HOME and PATH plus what the case adds; the real home is never read.

const SRC = resolve(import.meta.dir, "..", "src");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A home with the standalone files and a repos dir holding one project's rules. */
function standaloneHome(): { h: string; repos: string } {
  const h = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "repos-dir-home-"));
  dirs.push(h);
  const repos = join(h, "private-repos");
  mkdirSync(join(repos, "demo"), { recursive: true });
  writeFileSync(join(repos, "demo", "AGENTS.md"), "demo rules from the file\n");
  writeFileSync(join(h, ".omnislash_api_url"), "https://ob.example.org\n");
  writeFileSync(join(h, ".ob_api_token"), "file-token\n", { mode: 0o600 });
  writeFileSync(join(h, ".omnislash_repos_dir"), `${repos}\n`);
  return { h, repos };
}

/** What a fresh process with this HOME and env resolves: the API base, the token and demo's rules (or the error). */
function resolveIn(h: string, env: Record<string, string> = {}): { base: string | null; token: string; rules: string | null } | { error: string } {
  const script = `
    const { resolveApiBase, resolveApiToken } = await import(${JSON.stringify(join(SRC, "api", "config.ts"))});
    const { readProjectRules } = await import(${JSON.stringify(join(SRC, "repo-private.ts"))});
    try {
      console.log(JSON.stringify({ base: resolveApiBase(), token: resolveApiToken(), rules: readProjectRules("demo") }));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }));
    }`;
  const r = Bun.spawnSync([process.execPath, "-e", script], { env: { HOME: h, PATH: process.env.PATH ?? "", ...env }, cwd: h, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return JSON.parse(r.stdout.toString().trim());
}

describe("standalone config files", () => {
  test("API base, token and repos dir resolve from the ~/.omnislash_* files with no env", () => {
    const { h } = standaloneHome();
    expect(resolveIn(h)).toEqual({ base: "https://ob.example.org", token: "file-token", rules: "demo rules from the file\n" });
  });

  test("the env var beats the file", () => {
    const { h } = standaloneHome();
    const other = join(h, "env-repos");
    mkdirSync(join(other, "demo"), { recursive: true });
    writeFileSync(join(other, "demo", "AGENTS.md"), "env rules\n");
    expect(resolveIn(h, { OB_REPOS_DIR: other, OMNISLASH_API: "https://env.example.org", OMNISLASH_API_TOKEN: "env-token" })).toEqual({
      base: "https://env.example.org",
      token: "env-token",
      rules: "env rules\n",
    });
  });

  test("OMNISLASH_REPOS_DIR_FILE moves the file", () => {
    const { h, repos } = standaloneHome();
    rmSync(join(h, ".omnislash_repos_dir"));
    writeFileSync(join(h, "moved"), `${repos}\n`);
    expect(resolveIn(h)).toMatchObject({ rules: null });
    expect(resolveIn(h, { OMNISLASH_REPOS_DIR_FILE: join(h, "moved") })).toMatchObject({ rules: "demo rules from the file\n" });
  });

  test("a relative path in the file is refused, naming the file", () => {
    const { h } = standaloneHome();
    writeFileSync(join(h, ".omnislash_repos_dir"), "dev/omnibus/repos\n");
    expect(resolveIn(h)).toEqual({ error: `${join(h, ".omnislash_repos_dir")} names 'dev/omnibus/repos', which is not an absolute path; write the full path to the private repos directory` });
  });

  test("a missing directory in the file is refused, naming the file", () => {
    const { h } = standaloneHome();
    writeFileSync(join(h, ".omnislash_repos_dir"), `${join(h, "gone")}\n`);
    expect(resolveIn(h)).toEqual({ error: `${join(h, ".omnislash_repos_dir")} names '${join(h, "gone")}', which is not a directory` });
  });
});
