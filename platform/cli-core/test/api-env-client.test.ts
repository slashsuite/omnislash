// `ob env`, the client half of a shared project's secrets, driven through the CLI against the real
// API (real Postgres, an in-memory master key). The transport hands each request straight to the harness's
// handler, so a 404 or 403 here is the server's own answer, not a stub's.
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { POSTGRES_SERVABLE_COMMANDS } from "../../../apps/cli/src/db/servable.ts";
import { inMemoryMasterKey } from "../../../apps/cli/src/secrets.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { envSeams, localEnvBackend, spawnChild, type RunChild } from "../../../apps/cli/src/commands/env.ts";
import { freshDbPath, runCli, spawnBudget } from "../../../apps/cli/test/helpers.ts";
import { scopedUser, withScopedApi } from "./scoped-api-harness.ts";

const BUDGET = spawnBudget(6);
const BASE = "http://api-host.local";
const VALUE = "sk-live-env-client-0123456789";
const NEXT_VALUE = "sk-live-env-client-rotated-9876543210";
const alice = scopedUser("alice");

type Api = (req: Request) => Promise<Response>;

function deps(api: Api, token: string) {
  const transport: ApiTransport = async (req) => {
    const res = await api(new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }));
    return { status: res.status, body: await res.text() };
  };
  return { api: { base: BASE, token, transport } };
}

/** runCli, with process.stdout captured too: `env get` writes the value with printRaw, and `env run`'s child here. */
async function ob(api: Api, args: string[], opts: { stdin?: string; token?: string } = {}) {
  const writeOut = process.stdout.write.bind(process.stdout);
  const readStdin = Bun.stdin.text;
  let raw = "";
  (process.stdout.write as unknown) = (chunk: string | Uint8Array) => {
    raw += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    return true;
  };
  if (opts.stdin !== undefined) (Bun.stdin as unknown as { text: () => Promise<string> }).text = async () => opts.stdin!;
  try {
    const r = await runCli(freshDbPath(), args, deps(api, opts.token ?? alice.bearer));
    return { ...r, raw };
  } finally {
    (process.stdout.write as unknown) = writeOut;
    (Bun.stdin as unknown as { text: () => Promise<string> }).text = readStdin;
  }
}

/** A real child process, its stdout piped into this process's stdout so the test can read what it printed. */
const pipedChild: RunChild = async (argv, env) => {
  const proc = Bun.spawn({ cmd: argv, env, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  process.stdout.write(await new Response(proc.stdout).text());
  return await proc.exited;
};

function listing(dir: string): string[] {
  return readdirSync(dir).sort();
}

const masterKey = { secrets: { masterKey: inMemoryMasterKey() } };

describe("ob env over the API", () => {
  test(
    "env run puts alpha's secret in the child's environment, writes no file, and exits with the child's code",
    async () => {
      await withScopedApi(
        [alice.entry],
        async ({ api }) => {
          expect((await ob(api, ["env", "set", "NAME", "--project", "alpha"], { stdin: `${VALUE}\n` })).code).toBe(0);

          // A fresh working dir and TMPDIR, so the before/after listings see only what this run writes.
          const cwd = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "ob-env-cwd-"));
          const tmp = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "ob-env-tmp-"));
          const prevCwd = process.cwd();
          const prevTmp = process.env.TMPDIR;
          const prevChild = envSeams.runChild;
          process.chdir(cwd);
          process.env.TMPDIR = tmp;
          try {
            const before = { cwd: listing(cwd), tmp: listing(tmp) };
            envSeams.runChild = pipedChild;
            const r = await ob(api, ["env", "run", "--project", "alpha", "--", "printenv", "NAME"]);
            expect(r.code, r.err).toBe(0);
            expect(r.raw).toBe(`${VALUE}\n`);
            expect({ cwd: listing(cwd), tmp: listing(tmp) }).toEqual(before);

            // The real spawn, stdio inherited: it hands the secret to the child, and the child's exit code is ob's.
            envSeams.runChild = spawnChild;
            const real = await ob(api, ["env", "run", "--project", "alpha", "--", "sh", "-c", `test "$NAME" = '${VALUE}'`]);
            expect(real.code, real.err).toBe(0);
            const three = await ob(api, ["env", "run", "--project", "alpha", "--", "sh", "-c", "exit 3"]);
            expect(three.code, three.err).toBe(3);
            expect(three.err).toBe("");
            expect({ cwd: listing(cwd), tmp: listing(tmp) }).toEqual(before);
          } finally {
            envSeams.runChild = prevChild;
            process.chdir(prevCwd);
            if (prevTmp === undefined) delete process.env.TMPDIR;
            else process.env.TMPDIR = prevTmp;
            rmSync(cwd, { recursive: true, force: true });
            rmSync(tmp, { recursive: true, force: true });
          }

          const noCmd = await ob(api, ["env", "run", "--project", "alpha"]);
          expect(noCmd.code).toBe(2);

          // With no API configured, ob env runs on the local store (Postgres by default, so it is on the servable list).
          expect(POSTGRES_SERVABLE_COMMANDS.has("env")).toBe(true);
          const local = await runCli(freshDbPath(), ["env", "list", "--project", "nope"]);
          expect(local.code).toBe(1);
          expect(local.err).toContain("no project 'nope'");
        },
        masterKey,
      );
    },
    BUDGET,
  );

  test(
    "env get outside the grant is the server's not-found, exit 1; without --project it is a usage error, exit 2",
    async () => {
      await withScopedApi(
        [alice.entry],
        async ({ api }) => {
          const beta = await ob(api, ["env", "get", "NAME", "--project", "beta"]);
          expect(beta.code).toBe(1);
          expect(beta.err).toContain("no project 'beta'");
          expect(beta.raw).toBe("");

          const bare = await ob(api, ["env", "get", "NAME"]);
          expect(bare.code).toBe(2);
          expect(bare.err).toContain("--project");

          const badVersion = await ob(api, ["env", "get", "NAME", "--project", "alpha", "--version", "0"]);
          expect(badVersion.code).toBe(2);

          // The project is URL-encoded into the path: a name with a slash reaches the server as one project.
          const slashed = await ob(api, ["env", "list", "--project", "x/y"]);
          expect(slashed.code).toBe(1);
          expect(slashed.err).toContain("no project 'x/y'");

          // A value in argv is refused, not silently dropped for stdin.
          const argvValue = await ob(api, ["env", "set", "ARGV_NAME", VALUE, "--project", "alpha"], { stdin: `${NEXT_VALUE}\n` });
          expect(argvValue.code).toBe(2);
          expect(argvValue.err).toContain("takes one <name>");
          expect(argvValue.err).toContain("stdin");
          expect((await ob(api, ["env", "get", "ARGV_NAME", "--project", "alpha"])).code).toBe(1);
        },
        masterKey,
      );
    },
    BUDGET,
  );

  test(
    "set, get, rotate, list and rm round-trip, and the list never carries a value",
    async () => {
      await withScopedApi(
        [alice.entry],
        async ({ api }) => {
          const set = await ob(api, ["env", "set", "STRIPE_KEY", "--project", "alpha"], { stdin: `${VALUE}\n` });
          expect(set.code, set.err).toBe(0);
          expect(set.out).toBe("set `STRIPE_KEY` v1 in alpha\n");
          expect(set.out + set.raw + set.err).not.toContain(VALUE);

          const got = await ob(api, ["env", "get", "STRIPE_KEY", "--project", "alpha"]);
          expect(got.code, got.err).toBe(0);
          expect(got.raw).toBe(`${VALUE}\n`);
          expect(got.out).toBe("");

          const empty = await ob(api, ["env", "set", "OTHER", "--project", "alpha"], { stdin: "  \n" });
          expect(empty.code).toBe(2);

          const again = await ob(api, ["env", "set", "STRIPE_KEY", "--project", "alpha"], { stdin: `${NEXT_VALUE}\n` });
          expect(again.code).toBe(1);
          expect(again.err).toContain("rotate it");
          expect(again.err).not.toContain(NEXT_VALUE);

          const rotated = await ob(api, ["env", "rotate", "STRIPE_KEY", "--project", "alpha"], { stdin: `${NEXT_VALUE}\n` });
          expect(rotated.code, rotated.err).toBe(0);
          expect(rotated.out).toBe("rotated `STRIPE_KEY` to v2 in alpha\n");
          expect((await ob(api, ["env", "get", "STRIPE_KEY", "--project", "alpha"])).raw).toBe(`${NEXT_VALUE}\n`);
          expect((await ob(api, ["env", "get", "STRIPE_KEY", "--project", "alpha", "--version", "1"])).raw).toBe(`${VALUE}\n`);

          const list = await ob(api, ["env", "list", "--project", "alpha"]);
          expect(list.code, list.err).toBe(0);
          expect(list.out).toMatch(/^STRIPE_KEY\tv2\talice\t\S+\n$/);
          const json = await ob(api, ["env", "list", "--project", "alpha", "--json"]);
          expect(JSON.parse(json.out)).toMatchObject({ project: "alpha", secrets: [{ name: "STRIPE_KEY", version: 2, created_by: "alice" }] });
          for (const r of [list, json]) {
            expect(r.out + r.raw).not.toContain(VALUE);
            expect(r.out + r.raw).not.toContain(NEXT_VALUE);
          }

          const rm = await ob(api, ["env", "rm", "STRIPE_KEY", "--project", "alpha"]);
          expect(rm.code, rm.err).toBe(0);
          expect(rm.out).toBe("removed `STRIPE_KEY` (2 versions) from alpha\n");
          const gone = await ob(api, ["env", "get", "STRIPE_KEY", "--project", "alpha"]);
          expect(gone.code).toBe(1);
          expect(gone.err).toContain("no secret `STRIPE_KEY` in project 'alpha'");
        },
        masterKey,
      );
    },
    BUDGET,
  );

  test(
    "a name must be an environment variable name, and env run refuses names that change what a process runs",
    async () => {
      await withScopedApi(
        [alice.entry],
        async ({ api }) => {
          for (const bad of ["BAD-NAME", "BASH_FUNC_echo%%", "1ST", "A B", "A=B"]) {
            const r = await ob(api, ["env", "set", bad, "--project", "alpha"], { stdin: `${VALUE}\n` });
            expect(r.code, bad).toBe(1);
            expect(r.err).toContain("must match");
          }
          // A rotate is held to the same rule; the name check comes before the not-found.
          const rot = await ob(api, ["env", "rotate", "BAD-NAME", "--project", "alpha"], { stdin: `${VALUE}\n` });
          expect(rot.code).toBe(1);
          expect(rot.err).toContain("must match");

          const denied = [
            "PATH", "HOME", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "BASH_ENV", "ENV", "BASH_FUNC_x", "PS4", "SHELLOPTS", "IFS",
            "OB_API_TOKEN", "OMNISLASH_API", "PYTHONPATH", "PYTHONSTARTUP", "PERL5LIB", "PERL5OPT", "RUBYOPT", "RUBYLIB",
            "JAVA_TOOL_OPTIONS", "GIT_SSH_COMMAND", "GIT_EXEC_PATH", "PROMPT_COMMAND", "ZDOTDIR",
          ];
          for (const n of denied) {
            expect((await ob(api, ["env", "set", n, "--project", "alpha"], { stdin: `${VALUE}\n` })).code, n).toBe(0);
          }
          const prevChild = envSeams.runChild;
          let started = false;
          envSeams.runChild = async () => {
            started = true;
            return 0;
          };
          try {
            const r = await ob(api, ["env", "run", "--project", "alpha", "--", "true"]);
            expect(r.code).toBe(1);
            for (const n of denied) expect(r.err).toContain(n);
            expect(r.err).not.toContain(VALUE);
            expect(started).toBe(false);
          } finally {
            envSeams.runChild = prevChild;
          }
        },
        masterKey,
      );
    },
    BUDGET,
  );

  test(
    "env run refuses a bad name already stored, from before the name rule, without starting the child",
    async () => {
      await withScopedApi(
        [alice.entry],
        async ({ api, store }) => {
          expect((await ob(api, ["env", "set", "LEGACY", "--project", "alpha"], { stdin: `${VALUE}\n` })).code).toBe(0);
          // The server refuses this name on set, so write it under the row directly, as an old row would be.
          await store.q.update(store.t.projectSecret).set({ name: "LEGACY-NAME" }).where(eq(store.t.projectSecret.name, "LEGACY"));
          const listed = await ob(api, ["env", "list", "--project", "alpha", "--quiet"]);
          expect(listed.out).toBe("LEGACY-NAME\n");

          const prevChild = envSeams.runChild;
          let started = false;
          envSeams.runChild = async () => {
            started = true;
            return 0;
          };
          try {
            const r = await ob(api, ["env", "run", "--project", "alpha", "--", "true"]);
            expect(r.code).toBe(1);
            expect(r.err).toContain("env run refuses to set LEGACY-NAME");
            expect(r.err).not.toContain(VALUE);
            expect(started).toBe(false);
          } finally {
            envSeams.runChild = prevChild;
          }
        },
        masterKey,
      );
    },
    BUDGET,
  );

  test(
    "a value keeps its whitespace except one trailing newline, and the local backend audits as admin",
    async () => {
      await withScopedApi(
        [alice.entry],
        async ({ api, store }) => {
          const spaced = "  two words \t";
          expect((await ob(api, ["env", "set", "SPACED", "--project", "alpha"], { stdin: `${spaced}\n` })).code).toBe(0);
          expect((await ob(api, ["env", "get", "SPACED", "--project", "alpha"])).raw).toBe(`${spaced}\n`);
          expect((await ob(api, ["env", "set", "BLANK", "--project", "alpha"], { stdin: "  \n" })).code).toBe(2);

          // The local backend: the same handlers, with no deps, so the key comes from this machine's key file.
          const dir = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "ob-env-key-"));
          const keyFile = join(dir, "master.key");
          writeFileSync(keyFile, randomBytes(32).toString("base64"));
          chmodSync(keyFile, 0o600);
          const prevKey = process.env.OMNISLASH_MASTER_KEY_FILE;
          process.env.OMNISLASH_MASTER_KEY_FILE = keyFile;
          try {
            const local = localEnvBackend({ store });
            await local.set("beta", { name: "LOCAL_KEY", value: VALUE });
            expect((await local.read("beta", { name: "LOCAL_KEY" })).value).toBe(VALUE);
          } finally {
            if (prevKey === undefined) delete process.env.OMNISLASH_MASTER_KEY_FILE;
            else process.env.OMNISLASH_MASTER_KEY_FILE = prevKey;
            rmSync(dir, { recursive: true, force: true });
          }
          const events = (await store.q.select().from(store.t.event)).filter(
            (e) => e.type?.startsWith("project_secret.") && (JSON.parse(e.payload ?? "{}") as { project?: string }).project === "beta",
          );
          expect(events.map((e) => [e.type, e.actor])).toEqual([
            ["project_secret.set", "admin"],
            ["project_secret.read", "admin"],
          ]);
        },
        masterKey,
      );
    },
    BUDGET,
  );
});
