// `ob t3 team home <team>` makes a team's home repo and registers it in T3, and the team's role runs open there. Homes
// live in a temporary directory, the `t3` binary is a script that records its arguments, and T3 is the fake seam.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, spawnBudget, type CliResult } from "../../../apps/cli/test/helpers.ts";
import { installFakeT3, type FakeT3Install } from "../../../apps/cli/test/fake-t3.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { checkoutOf } from "../../../apps/cli/src/commands/t3-team.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { openStore, sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { listAgents } from "../../cli-coord/src/agent.ts";
import { listSpinoffs, repoDispatchSlugWith } from "../../cli-coord/src/commands/spinoff.ts";
import { worktreeRepoOf } from "../../../apps/cli/src/t3/dispatch.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";

const REPO = worktreeRepoOf(checkoutOf(process.cwd())) ?? checkoutOf(process.cwd());
const CWD = process.cwd();
const ENV = ["HOME", "OB_TEAM_HOMES_DIR", "T3_BIN", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_CONFIG_GLOBAL"] as const;

let saved: Array<string | undefined>;
let root: string;
/** Team `crew`'s home. */
let home: string;
let addLog: string;
let fake: FakeT3Install;

beforeEach(() => {
  saved = ENV.map((k) => process.env[k]);
  root = realpathSync(mkdtempSync(join(tmpdir(), "ob-team-home-")));
  home = join(root, "dev", "crew", "home");
  addLog = join(root, "t3-add.log");
  const bin = join(root, "t3");
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${addLog}'\n`);
  chmodSync(bin, 0o755);
  process.env.HOME = root;
  delete process.env.OB_TEAM_HOMES_DIR;
  process.env.T3_BIN = bin;
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  for (const who of ["AUTHOR", "COMMITTER"]) {
    process.env[`GIT_${who}_NAME`] = "Test";
    process.env[`GIT_${who}_EMAIL`] = "test@example.test";
  }
  fake = installFakeT3([REPO]);
  // T3 lists the home once the fake binary was asked to add it.
  const listed = fake.seam.projects;
  fake.seam.projects = async () => {
    const all = await listed();
    return adds().length > 0 ? [...all, { ...all[0]!, id: "proj-home", workspaceRoot: home }] : all;
  };
});

afterEach(() => {
  process.chdir(CWD);
  fake.restore();
  ENV.forEach((k, i) => {
    if (saved[i] === undefined) delete process.env[k];
    else process.env[k] = saved[i];
  });
  rmSync(root, { recursive: true, force: true });
});

const adds = () => (existsSync(addLog) ? readFileSync(addLog, "utf8").trim().split("\n") : []);

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const commits = () => git(home, "log", "--format=%s").split("\n");

interface Harness {
  run(...args: string[]): Promise<CliResult>;
  ok(...args: string[]): Promise<CliResult>;
  store: Store;
}

/** Team `crew` (🛶 The Crew) with members `oar` (its checkout is this repo) and `sail` (not on this machine); `keel` is in team `dock`. */
async function seed(run: Harness["run"], store: Store): Promise<Harness> {
  const ok: Harness["ok"] = async (...args) => {
    const res = await run(...args);
    expect({ code: res.code, err: res.code === 0 ? "" : res.err }).toEqual({ code: 0, err: "" });
    return res;
  };
  await ok("t3", "team", "add", "crew", "--icon", "🛶", "--display-name", "The Crew");
  await ok("t3", "team", "add", "dock");
  for (const p of ["oar", "sail"]) await ok("project", "add", p, "--kind", "side", "--team", "crew");
  await ok("project", "add", "keel", "--kind", "side", "--team", "dock");
  await setConfig(store, "repo_checkouts", JSON.stringify({ oar: REPO }));
  return { run, ok, store };
}

async function local(): Promise<Harness> {
  const dbPath = freshDbPath();
  const store = sqliteStoreFor(openDb(dbPath, { create: true }));
  return seed((...args) => runCli(dbPath, args), store);
}

const seat = async (h: Harness, team = "crew") => (await listAgents(h.store)).find((a) => a.id === `architect-${team}`)?.worktree;

/** The first run makes everything, the second changes nothing. */
async function makesThenKeeps(h: Harness): Promise<void> {
  const first = await h.ok("t3", "team", "home", "crew", "--json");
  expect(JSON.parse(first.out)).toEqual({ team: "crew", path: home, project_id: "proj-home", changed: true });
  expect(git(home, "config", "--local", "ob.team")).toBe("crew");
  expect(git(home, "branch", "--show-current")).toBe("main");
  expect(git(home, "ls-files").split("\n")).toEqual(["AGENTS.md", "CLAUDE.md"]);
  expect(readFileSync(join(home, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
  const agents = readFileSync(join(home, "AGENTS.md"), "utf8");
  expect(agents).toContain("# Team crew");
  expect(agents).toContain(`- oar: \`${REPO}\`\n- sail: not on this machine\n`);
  expect(agents).toContain("ob role status crew");
  expect(commits()).toEqual(["chore: update the team home"]);
  expect(adds()).toEqual([`project add --title 🛶 The Crew ${home}`]);

  const second = await h.ok("t3", "team", "home", "crew", "--json");
  expect(JSON.parse(second.out).changed).toBe(false);
  expect(commits()).toHaveLength(1);
  expect(adds()).toHaveLength(1);
  expect((await h.ok("t3", "team", "home", "crew", "--quiet")).out).toBe(`${home}\n`);
}

describe("ob t3 team home", () => {
  test("makes the repo, the marker, both files, one commit and one T3 project; a second run changes nothing", async () => {
    await makesThenKeeps(await local());
  }, spawnBudget(40));

  test("the same over the API", async () => {
    const lease = await leaseRealPgDb();
    const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
    const base = "https://ob.example.test";
    const api = createObApi({ store: async () => store, token: () => ({ token: "test-token", path: "/nowhere", reason: null, message: null }) });
    const deps = {
      api: {
        base,
        token: "test-token",
        transport: async (req: { url: string; method: string; headers: Record<string, string>; body?: string }) => {
          const res = await api(new Request(req.url.replace(base, "http://api-host.local"), { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
          return { status: res.status, body: await res.text() };
        },
      },
    };
    try {
      await makesThenKeeps(await seed((...args) => runCli(freshDbPath(), args, deps), store));
    } finally {
      await store.close?.();
    }
  }, spawnBudget(40));

  test("a changed member list makes one more commit, and keeps text outside the block and other staged work", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    const file = join(home, "AGENTS.md");
    writeFileSync(file, `Above.\n\n${readFileSync(file, "utf8")}\nBelow.\n`);
    writeFileSync(join(home, "CLAUDE.md"), "Mine.\n");
    writeFileSync(join(home, "notes.md"), "draft\n");
    git(home, "add", "notes.md");
    await h.ok("t3", "team", "move", "keel", "crew");
    await h.ok("t3", "team", "home", "crew");
    const agents = readFileSync(file, "utf8");
    expect(agents.startsWith("Above.\n\n<!--")).toBe(true);
    expect(agents.endsWith("-->\n\nBelow.\n")).toBe(true);
    expect(agents.match(/# Team crew/g)).toHaveLength(1);
    expect(agents).toContain("- keel: not on this machine");
    expect(readFileSync(join(home, "CLAUDE.md"), "utf8")).toBe("Mine.\n");
    expect(commits()).toHaveLength(2);
    expect(git(home, "status", "--porcelain")).toBe("A  notes.md");
  }, spawnBudget(40));

  test("a start marker with no end above the block is kept as text, with the text around it", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    const file = join(home, "AGENTS.md");
    const block = readFileSync(file, "utf8");
    const text = `${block.split("\n")[0]}\nMine above.\n\n${block}\nMine below.\n`;
    writeFileSync(file, text);
    await h.ok("t3", "team", "home", "crew");
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(JSON.parse((await h.ok("t3", "team", "home", "crew", "--json")).out).changed).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(text);
  }, spawnBudget(40));

  test("goes beside the member checkouts, and AGENTS.md lists each member's on the first run", async () => {
    const h = await local();
    const dev = join(root, "dev");
    for (const p of ["keel", "mast", "rope", "home"]) {
      if (p !== "keel") await h.ok("project", "add", p, "--kind", "side", "--team", "dock");
      await h.ok("t3", "team", "move", p, "crew");
    }
    const at = (...path: string[]) => {
      mkdirSync(join(dev, ...path), { recursive: true });
      git(join(dev, ...path), "init", "-q");
      return join(dev, ...path);
    };
    at("oar"); // mapped to REPO, which beats both places
    at("crew", "oar");
    const sail = at("crew", "sail");
    at("keel");
    const keel = at("crew", "keel");
    const mast = at("mast");
    at("scratch", "rope");
    await setConfig(h.store, "repo_checkouts", JSON.stringify({ oar: REPO, sail: join(root, "gone") }));
    expect(JSON.parse((await h.ok("t3", "team", "home", "crew", "--json")).out).path).toBe(home);
    const lines = readFileSync(join(home, "AGENTS.md"), "utf8").split("\n");
    for (const [id, path] of Object.entries({ oar: REPO, sail, keel, mast })) expect(lines).toContain(`- ${id}: \`${path}\``);
    for (const id of ["rope", "home"]) expect(lines).toContain(`- ${id}: not on this machine`);
    expect(readdirSync(join(dev, "crew")).sort()).toEqual(["home", "keel", "oar", "sail"]);
  }, spawnBudget(60));

  test("a team folder that is itself a git repo is refused, changing nothing", async () => {
    const h = await local();
    const folder = join(root, "dev", "crew");
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q");
    const res = await h.run("t3", "team", "home", "crew");
    expect(res.code).toBe(1);
    expect(res.err).toContain(`${folder} is a git repo`);
    expect(readdirSync(folder)).toEqual([".git"]);
    expect(adds()).toEqual([]);
  }, spawnBudget(20));

  test("OB_TEAM_HOMES_DIR is the parent of the team folders", async () => {
    const h = await local();
    process.env.OB_TEAM_HOMES_DIR = join(root, "homes");
    home = join(root, "homes", "crew", "home");
    expect((await h.ok("t3", "team", "home", "crew", "--quiet")).out).toBe(`${home}\n`);
  }, spawnBudget(20));

  test("a directory that is not the home is refused untouched, inside another home too", async () => {
    const h = await local();
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "keep.txt"), "x");
    // A repo above carries the marker: a plain directory inside it must not read as the home.
    git(root, "init", "-q");
    git(root, "config", "ob.team", "crew");
    const res = await h.run("t3", "team", "home", "crew");
    expect(res.code).toBe(1);
    expect(res.err).toContain(`${home} exists and is not team crew's home`);
    expect(readdirSync(home)).toEqual(["keep.txt"]);
    expect(adds()).toEqual([]);
  }, spawnBudget(20));

  test("a half-made home (the marker, no commit) is finished", async () => {
    const h = await local();
    mkdirSync(home, { recursive: true });
    git(home, "init", "-q", "-b", "main");
    git(home, "config", "ob.team", "crew");
    await h.ok("t3", "team", "home", "crew");
    expect(commits()).toHaveLength(1);
  }, spawnBudget(20));

  test("a `t3 project add` that leaves no project fails with the command to run", async () => {
    const h = await local();
    writeFileSync(process.env.T3_BIN!, "#!/bin/sh\necho 'no server' >&2\nexit 1\n");
    const res = await h.run("t3", "team", "home", "crew");
    expect(res.code).toBe(1);
    expect(res.err).toContain("no server");
    expect(res.err).toContain(`${process.env.T3_BIN} project add --title '🛶 The Crew' ${home}`);
  }, spawnBudget(20));
});

describe("role runs open in the home", () => {
  test("with no home the run opens in the cwd's checkout, and is reused unmoved once there is one", async () => {
    const h = await local();
    await h.ok("role", "start", "crew", "architect");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-0"]);
    await h.ok("t3", "team", "home", "crew");
    expect((await h.ok("role", "start", "crew", "architect")).out).toContain("nothing launched");
    expect(fake.launches).toHaveLength(1);
    expect(await seat(h)).toBe(REPO);
  }, spawnBudget(40));

  test("with a home, a run started elsewhere opens on the home's T3 project", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    await h.ok("role", "start", "crew", "architect");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-home"]);
    expect(await seat(h)).toBe(home);
  }, spawnBudget(40));

  test("a home T3 has no project for warns and the cwd's checkout is used", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    rmSync(addLog);
    const res = await h.ok("role", "start", "crew", "architect");
    expect(res.err).toContain("ob t3 team home crew");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-0"]);
    expect(await seat(h)).toBe(REPO);
  }, spawnBudget(40));

  test("a message starts the run in the home", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    await h.ok("send", "crew", "sentinel", "hello", "--from", "tester");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-home"]);
  }, spawnBudget(40));

  test("the tick starts the run in the home", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    await h.ok("send", "crew", "architect", "hello", "--from", "tester", "--no-deliver");
    expect(fake.launches).toHaveLength(0);
    await h.ok("role", "tick");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-home"]);
  }, spawnBudget(40));

  test("`ob t3 architect` with no team takes it from the home, and from a worktree of it", async () => {
    const h = await local();
    await h.ok("t3", "team", "home", "crew");
    process.chdir(home);
    expect(JSON.parse((await h.ok("t3", "architect", "--json")).out)).toMatchObject({ team: "crew", created: true });
    const worktree = join(root, "t3-worktree");
    git(home, "worktree", "add", "-q", worktree);
    process.chdir(worktree);
    expect(JSON.parse((await h.ok("t3", "architect", "--json")).out)).toMatchObject({ team: "crew", created: false });
  }, spawnBudget(40));
});

describe("commands run from inside a home", () => {
  /** Crew's home is made and is the cwd; team `boat` has no home and the one member given. */
  async function inHome(boatMember: string): Promise<Harness> {
    const h = await local();
    await h.ok("project", "add", "hull", "--kind", "side", "--team", "dock");
    await setConfig(h.store, "repo_checkouts", JSON.stringify({ oar: REPO, hull: REPO }));
    await h.ok("t3", "team", "add", "boat");
    await h.ok("t3", "team", "move", boatMember, "boat");
    await h.ok("t3", "team", "home", "crew");
    process.chdir(home);
    return h;
  }

  test("a message to a team with no home opens its run in a member's checkout", async () => {
    const h = await inHome("hull");
    git(home, "init", "-q", "hull"); // a clone in the cwd named like the member is not its checkout
    await h.ok("send", "boat", "architect", "hello", "--from", "tester");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-0"]);
    expect(await seat(h, "boat")).toBe(REPO);
  }, spawnBudget(40));

  test("with no member checkout the message is stored, nothing is launched and the error names the fix", async () => {
    const h = await inHome("keel");
    const res = await h.run("send", "boat", "architect", "hello", "--from", "tester");
    expect(res.code).toBe(1);
    expect(res.out + res.err).toContain("ob t3 team home boat");
    expect(fake.launches).toEqual([]);
    expect((await h.ok("inbox", "boat", "architect")).out).toContain("hello");
  }, spawnBudget(40));

  test("a message to the home's own team is delivered when T3 has no project for the home", async () => {
    const h = await inHome("hull");
    rmSync(addLog);
    await setConfig(h.store, "repo_checkouts", JSON.stringify({ oar: home, sail: REPO })); // a member mapped to a home is skipped
    await h.ok("send", "crew", "architect", "hello", "--from", "tester");
    expect(fake.launches.map((l) => l.projectId)).toEqual(["proj-0"]);
    expect(await seat(h)).toBe(REPO);
  }, spawnBudget(40));

  test("a home, a directory in it and a worktree of it are refused as the repo to build in", async () => {
    const h = await inHome("hull");
    const ref = (await h.ok("add", "Mend the keel", "--project", "keel", "-q")).out.trim();
    expect(ref).not.toBe("");
    const worktree = join(root, "t3-worktree");
    git(home, "worktree", "add", "-q", worktree);
    const inside = join(home, "notes");
    mkdirSync(inside);
    const before = git(home, "worktree", "list");
    const refused = async (...args: string[]) => {
      const res = await h.run("spinoff", ...args, "--no-check", "test");
      expect(res.code).not.toBe(0);
      expect(res.err).toContain("is team crew's home");
      expect(res.err).toContain("--repo <member checkout>");
    };
    for (const dir of [home, worktree, inside]) {
      process.chdir(dir);
      await refused(ref);
      await refused("queue", ref);
    }
    process.chdir(REPO);
    await refused(ref, "--repo", home);
    await refused("queue", ref, "--repo", worktree);
    expect(await listSpinoffs(h.store)).toEqual([]);
    expect(git(home, "worktree", "list")).toBe(before);
    expect(fake.launches).toEqual([]);
    for (const dir of [home, worktree]) {
      const { slug, error } = repoDispatchSlugWith({}, dir, dir, root);
      expect(slug).toBeNull();
      expect(error).toContain("is team crew's home");
      expect(error).not.toContain("repo_checkouts");
    }
  }, spawnBudget(60));

  test("`ob spinoff drain` exits 2 and names the flags, with --repo naming the home too", async () => {
    const h = await inHome("hull");
    for (const [cwd, args] of [[home, []], [REPO, ["--repo", home]]] as const) {
      process.chdir(cwd);
      const res = await h.run("spinoff", "drain", ...args);
      expect(res.code).toBe(2);
      expect(res.err).toContain("is team crew's home");
      expect(res.err).toContain("--repo <slug|path>");
      expect(res.err).toContain("--all");
    }
  }, spawnBudget(40));

  test("`ob add` with no --project still exits 2 naming --project", async () => {
    const h = await inHome("hull");
    const res = await h.run("add", "Mend the keel");
    expect(res.code).toBe(2);
    expect(res.err).toContain("--project");
  }, spawnBudget(40));
});
