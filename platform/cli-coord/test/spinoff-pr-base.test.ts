// A branch whose PR targets a base ahead of main (a `dev` branch) is measured against that base, not main: the
// commit-message guard and the changed-file comparison read only the PR's own commits. Real git repos with an
// origin; gh is faked behind the shell seam, every other command runs for real.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setSh, baseRefFor, cleanRepoLeakLines, commitsPastMainFor, readChangedPaths, showFilesFor } from "../src/commands/spinoff.ts";

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

function git(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", dir, ...args], { env: ENV });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function commit(dir: string, file: string, msg: string): void {
  writeFileSync(join(dir, file), `${file} ${msg}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
}

type Gh = { base?: string; fail?: string };

/** Real shell for everything but gh, which answers `baseRefName` from `gh` and has no PR text. */
function fakeGh(gh: Gh): { calls: string[][]; fetches: () => number } {
  const calls: string[][] = [];
  let fetches = 0;
  restores.push(
    __setSh((cmd, cwd) => {
      if (cmd[0] === "gh") {
        calls.push(cmd);
        if (gh.fail) return { ok: false, out: "", err: gh.fail };
        if (cmd.some((a) => a.includes("baseRefName")) && gh.base) return { ok: true, out: JSON.stringify({ baseRefName: gh.base }), err: "" };
        return { ok: false, out: "", err: 'no pull requests found for branch "feat"' };
      }
      if (cmd.includes("fetch")) fetches++;
      const p = Bun.spawnSync(cmd, cwd === undefined ? { env: ENV } : { cwd, env: ENV });
      return { ok: p.exitCode === 0, out: p.stdout.toString(), err: p.stderr.toString().trim() };
    }),
  );
  return { calls, fetches: () => fetches };
}

function captureStderr(): () => string {
  let text = "";
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((s: string | Uint8Array) => {
    text += String(s);
    return true;
  }) as typeof process.stderr.write;
  restores.push(() => {
    process.stderr.write = orig;
  });
  return () => text;
}

/**
 * An origin with `main` and a `dev` one commit ahead carrying APP-9, and a clone with branch `feat` cut from
 * origin/dev and one clean commit of its own (`own.ts`). `pushDev: false` leaves dev off the origin.
 */
function seed(opts: { pushDev?: boolean; ownMsg?: string } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "pr-base-"));
  restores.push(() => rmSync(root, { recursive: true, force: true }));
  const origin = join(root, "origin.git");
  const dir = join(root, "work");
  Bun.spawnSync(["git", "init", "-q", "--bare", "-b", "main", origin]);
  Bun.spawnSync(["git", "clone", "-q", origin, dir], { env: ENV });
  git(dir, "checkout", "-q", "-b", "main");
  commit(dir, "base.ts", "chore: start");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "-b", "dev");
  commit(dir, "dev.ts", "feat: dev work for APP-9");
  if (opts.pushDev !== false) git(dir, "push", "-q", "origin", "dev");
  git(dir, "checkout", "-q", "-b", "feat");
  commit(dir, "own.ts", opts.ownMsg ?? "fix(web): the button saves");
  git(dir, "checkout", "-q", "main");
  return dir;
}

// Local main is level with origin/main here, so mainRefFor answers the local `main`.
const rowFor = (dir: string) => ({ repo: "igrow-app", branch: "feat", worktree: dir, ticket_ref: "APP-12" });

describe("the PR base, not main", () => {
  test("a dev-based PR whose base carries a foreign ref passes the commit guard, with one gh call", () => {
    const dir = seed();
    const sh = fakeGh({ base: "dev" });
    const err = captureStderr();
    expect(cleanRepoLeakLines(rowFor(dir), ["APP"])).toEqual([]);
    expect(err()).toBe("");
    expect(baseRefFor(dir, "feat").ref).toBe("origin/dev");
    expect(commitsPastMainFor(dir, "feat")).toBe(1);
    expect(sh.calls).toHaveLength(1);
  });

  test("a foreign ref in the PR's own commits is still refused, by name", () => {
    const dir = seed({ ownMsg: "fix(web): the button saves APP-9" });
    fakeGh({ base: "dev" });
    const lines = cleanRepoLeakLines(rowFor(dir), ["APP"]);
    expect(lines.join("\n")).toContain("APP-9");
  });

  test("show's files: only the branch's own files are unplanned", () => {
    const dir = seed();
    fakeGh({ base: "dev" });
    const files = showFilesFor(rowFor(dir), ["base.ts"]);
    expect(files.unplanned).toEqual(["own.ts"]);
  });

  test("the base a gh read learned is kept, so gateable finds it with no gh call", () => {
    const dir = seed();
    fakeGh({ base: "dev" });
    expect(baseRefFor(dir, "feat", { gh: true }).source).toBe("pr");
    expect(git(dir, "config", "--get", "branch.feat.ob-base")).toBe("dev");
    const { calls } = fakeGh({ fail: "gh must not be called" });
    expect(readChangedPaths(dir, "feat", null)).toEqual(["own.ts"]);
    expect(baseRefFor(dir, "feat")).toEqual({ ref: "origin/dev", base: "dev", source: "ob-base" });
    expect(calls).toEqual([]);
  });

  test("a PR retargeted to main clears the kept base", () => {
    const dir = seed();
    git(dir, "config", "branch.feat.ob-base", "dev");
    fakeGh({ base: "main" });
    expect(baseRefFor(dir, "feat", { gh: true }).base).toBe("main");
    expect(Bun.spawnSync(["git", "-C", dir, "config", "--get", "branch.feat.ob-base"]).exitCode).not.toBe(0);
  });
});

describe("the fallbacks to main, each said on stderr", () => {
  test("no PR: main, and the guard reads dev's commit as the branch's", () => {
    const dir = seed();
    fakeGh({});
    const err = captureStderr();
    expect(baseRefFor(dir, "feat", { gh: true }).ref).toBe("main");
    expect(err()).toContain("base: could not read the PR base (no pull request for feat); measuring against main");
    expect(cleanRepoLeakLines(rowFor(dir), ["APP"]).join("\n")).toContain("APP-9");
  });

  test("gh fails: main, and the handoff is not refused for that alone", () => {
    const dir = seed();
    fakeGh({ fail: "HTTP 502: bad gateway" });
    const err = captureStderr();
    expect(baseRefFor(dir, "feat", { gh: true }).ref).toBe("main");
    expect(err()).toContain("base: could not read the PR base (HTTP 502: bad gateway); measuring against main");
  });

  test("origin/<base> missing and the fetch fails: main, and a refusal names the base and the fetch", () => {
    const dir = seed({ pushDev: false });
    fakeGh({ base: "dev" });
    const err = captureStderr();
    const b = baseRefFor(dir, "feat", { gh: true });
    expect(b).toEqual({ ref: "main", base: "main", source: "main", wanted: "dev" });
    expect(err()).toContain("base: could not fetch origin/dev");
    expect(err()).toContain("measuring against main");
    const lines = cleanRepoLeakLines(rowFor(dir), ["APP"]).join("\n");
    expect(lines).toContain("APP-9");
    expect(lines).toContain("git fetch origin dev");
  });

  test("a base that cannot be fetched is tried once per command, and never stored", () => {
    const dir = seed({ pushDev: false });
    const sh = fakeGh({ base: "dev" });
    const err = captureStderr();
    cleanRepoLeakLines(rowFor(dir), ["APP"]);
    commitsPastMainFor(dir, "feat");
    baseRefFor(dir, "feat", { gh: true });
    expect(sh.fetches()).toBe(1);
    expect(err().match(/base: could not fetch/g)).toHaveLength(1);
    expect(Bun.spawnSync(["git", "-C", dir, "config", "--get", "branch.feat.ob-base"]).exitCode).not.toBe(0);
  });

  test("a read without gh never fetches a kept base that is gone", () => {
    const dir = seed({ pushDev: false });
    git(dir, "config", "branch.feat.ob-base", "dev");
    const sh = fakeGh({ fail: "gh must not be called" });
    expect(readChangedPaths(dir, "feat", null).sort()).toEqual(["dev.ts", "own.ts"]);
    expect(sh.fetches()).toBe(0);
    expect(sh.calls).toEqual([]);
  });

  test("a PR that is gone clears the kept base", () => {
    const dir = seed();
    git(dir, "config", "branch.feat.ob-base", "dev");
    fakeGh({});
    captureStderr();
    expect(baseRefFor(dir, "feat", { gh: true }).ref).toBe("main");
    expect(Bun.spawnSync(["git", "-C", dir, "config", "--get", "branch.feat.ob-base"]).exitCode).not.toBe(0);
  });

  test("origin/<base> missing locally is fetched once", () => {
    const dir = seed();
    git(dir, "update-ref", "-d", "refs/remotes/origin/dev");
    const sh = fakeGh({ base: "dev" });
    expect(baseRefFor(dir, "feat", { gh: true }).ref).toBe("origin/dev");
    expect(sh.fetches()).toBe(1);
  });
});
