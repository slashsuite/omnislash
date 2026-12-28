import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { migratedDbPath, spawnBudget } from "./helpers.ts";
import { addProject } from "./helpers.ts";

// ~/.omnislash_wiki_dir names the default wiki for a standalone install. os.homedir() is fixed for the life of a
// process, so each case runs `ob wiki` in a child whose environment is only HOME, PATH and what the case adds.

const SRC = resolve(import.meta.dir, "..", "src");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A home whose wiki-dir file names `<home>/my-wiki`, which holds one topic page. */
function home(): { h: string; wiki: string; file: string } {
  const h = realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "wiki-dir-home-")));
  dirs.push(h);
  const wiki = join(h, "my-wiki");
  mkdirSync(join(wiki, "topics"), { recursive: true });
  writeFileSync(join(wiki, "topics", "from-file.md"), "# from the file\n");
  const file = join(h, ".omnislash_wiki_dir");
  writeFileSync(file, `${wiki}\n`);
  return { h, wiki, file };
}

/** A fake OmniSlash checkout under `root`, with one topic page of its own. */
function omnislashCheckout(root: string): void {
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, "wiki", "topics"), { recursive: true });
  writeFileSync(join(root, "wiki", "README.md"), "# wiki\n");
  writeFileSync(join(root, "wiki", "topics", "from-checkout.md"), "# from the checkout\n");
  mkdirSync(join(root, "apps", "cli", "src", "commands"), { recursive: true });
  writeFileSync(join(root, "apps", "cli", "src", "commands", "wiki.ts"), "");
}

/** The home's own migrated database, made once so a later command sees an earlier one's writes. */
function dbFor(h: string): string {
  const path = join(h, "ob.sqlite");
  return existsSync(path) ? path : migratedDbPath(path);
}

function ob(h: string, cwd: string, args: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  const r = Bun.spawnSync([process.execPath, join(SRC, "index.ts"), ...args], {
    env: { HOME: h, PATH: process.env.PATH ?? "", OMNISLASH_DB: dbFor(h), OMNISLASH_STORE: "sqlite", OMNISLASH_DISABLE_FRONTIER: "1", ...env },
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: r.exitCode ?? -1, out: r.stdout.toString(), err: r.stderr.toString() };
}

const logArgs = ["wiki", "log", "ops", "an entry", "--what", "w", "--date", "2026-12-11"];

describe("the wiki-dir file", () => {
  test("outside an OmniSlash checkout the file's directory is read", () => {
    const { h } = home();
    const r = ob(h, h, ["wiki", "from-file"]);
    expect(r.err).toBe("");
    expect(r.out).toContain("from the file");
  }, spawnBudget(20));

  test("OB_WIKI_DIR wins over the file", () => {
    const { h } = home();
    const env = join(h, "env-wiki");
    mkdirSync(join(env, "topics"), { recursive: true });
    writeFileSync(join(env, "topics", "from-env.md"), "# from the env\n");
    const r = ob(h, h, ["wiki", "from-env"], { OB_WIKI_DIR: env });
    expect(r.out).toContain("from the env");
  }, spawnBudget(20));

  test("inside an OmniSlash checkout its wiki/ wins over the file, for reads and wiki log", () => {
    const { h, wiki } = home();
    const root = join(h, "omnislash");
    omnislashCheckout(root);
    expect(ob(h, root, ["wiki", "from-checkout"]).out).toContain("from the checkout");
    expect(ob(h, root, ["wiki", "from-file"]).code).not.toBe(0);
    expect(ob(h, root, logArgs).code).toBe(0);
    expect(existsSync(join(root, "wiki", "incidents", "ops.md"))).toBe(true);
    expect(existsSync(join(wiki, "incidents"))).toBe(false);
  }, spawnBudget(20));

  test("wiki log in a checkout with no wiki/ writes into the file's directory", () => {
    const { h, wiki } = home();
    const bare = join(h, "bare");
    mkdirSync(join(bare, ".git"), { recursive: true });
    const r = ob(h, bare, logArgs);
    expect(r.code).toBe(0);
    expect(readFileSync(join(wiki, "incidents", "ops.md"), "utf8")).toContain("## 2026-12-11: an entry");
    expect(existsSync(join(bare, "wiki"))).toBe(false);
  }, spawnBudget(20));

  test("wiki log outside any git checkout writes into the file's directory", () => {
    const { h, wiki } = home();
    expect(ob(h, h, logArgs).code).toBe(0);
    expect(readFileSync(join(wiki, "incidents", "ops.md"), "utf8")).toContain("## 2026-12-11: an entry");
  }, spawnBudget(20));

  test("wiki refresh outside a checkout writes into the file's directory", async () => {
    const { h, wiki } = home();
    const add = await addProject(async (a) => ob(h, h, a), "demo", "--kind", "side");
    expect(add.err).toBe("");
    const r = ob(h, h, ["wiki", "refresh"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("refreshed 1 (demo)");
    expect(readFileSync(join(wiki, "projects", "demo.md"), "utf8")).toContain("- slug: demo");
  }, spawnBudget(20));

  test("OMNISLASH_WIKI_DIR_FILE moves the file", () => {
    const { h, wiki, file } = home();
    rmSync(file);
    writeFileSync(join(h, "moved"), `${wiki}\n`);
    expect(ob(h, h, ["wiki", "from-file"], { OMNISLASH_WIKI_DIR_FILE: join(h, "moved") }).out).toContain("from the file");
  }, spawnBudget(20));

  test("a relative path in the file is refused, naming the file", () => {
    const { h, file } = home();
    writeFileSync(file, "dev/wiki\n");
    const r = ob(h, h, ["wiki", "from-file"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(`${file} names 'dev/wiki', which is not an absolute path`);
    expect(ob(h, h, logArgs).err).toContain(`${file} names 'dev/wiki'`);
  }, spawnBudget(20));

  test("a missing directory in the file is refused, naming the file", () => {
    const { h, file } = home();
    writeFileSync(file, `${join(h, "gone")}\n`);
    const r = ob(h, h, ["wiki", "from-file"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(`${file} names '${join(h, "gone")}', which is not a directory`);
  }, spawnBudget(20));

  test("with no file, wiki log outside a checkout refuses as before and names the file", () => {
    const { h, file } = home();
    rmSync(file);
    const r = ob(h, h, logArgs);
    expect(r.code).toBe(1);
    expect(r.err).toContain("is in no git checkout");
    expect(r.err).toContain(file);
    expect(ob(h, h, ["wiki", "from-file"]).code).not.toBe(0);
  }, spawnBudget(20));
});
