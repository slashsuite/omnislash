// ob 582: the deploy record -- `ob deploy status` / `ob deploy record` on the direct (sqlite) path.
// The API half lives in api-deploy-582.test.ts; the db-migration e2e covers the table's migration.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countSpawns, freshDbPath, runCli, useEnv } from "../../../apps/cli/test/helpers.ts";
import {
  DEPLOY_START_ARGV,
  LIVE_DEPLOY_UNKNOWN,
  liveDeploySshArgv,
  runLiveDeploy,
} from "../../../apps/cli/src/commands/deploy.ts";

const SHA_A = "320207e9a1b2c3d4e5f60718293a4b5c6d7e8f901";
const SHA_B = "0dfd09b9c8d7e6f5a4b3c2d1e0f1029384756aabb";

describe("ob deploy status (582)", () => {
  test("with no records, status says so and --json is an empty array", async () => {
    const path = freshDbPath();
    const r = await runCli(path, ["deploy", "status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("no deploys recorded yet");
    const j = await runCli(path, ["deploy", "status", "--json"]);
    expect(j.code).toBe(0);
    expect(JSON.parse(j.out)).toEqual([]);
  });

  test("record then status shows target, host, unit, sha, at, result", async () => {
    const path = freshDbPath();
    const rec = await runCli(path, [
      "deploy",
      "record",
      "--target", "live",
      "--host", "api-host",
      "--unit", "omnislash-web.service",
      "--sha", SHA_A,
      "--result", "ok",
      "--at", "2026-09-03T12:00:00.000Z",
    ]);
    expect(rec.code).toBe(0);
    expect(rec.out).toContain("recorded ok for live @ 320207e9");

    const r = await runCli(path, ["deploy", "status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("live");
    expect(r.out).toContain("api-host");
    expect(r.out).toContain("omnislash-web.service");
    expect(r.out).toContain(SHA_A);
    expect(r.out).toContain("2026-09-03T12:00:00.000Z");
    expect(r.out).toContain("ok");

    const j = await runCli(path, ["deploy", "status", "--json"]);
    expect(j.code).toBe(0);
    expect(JSON.parse(j.out)).toEqual([
      {
        target: "live",
        host: "api-host",
        unit: "omnislash-web.service",
        sha: SHA_A,
        at: "2026-09-03T12:00:00.000Z",
        result: "ok",
        smoke: null,
      },
    ]);
  });

  test("bare `deploy` is a status, and status -q prints targets only", async () => {
    const path = freshDbPath();
    await runCli(path, ["deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service", "--sha", SHA_A, "--result", "ok"]);
    const bare = await runCli(path, ["deploy"]);
    expect(bare.code).toBe(0);
    expect(bare.out).toContain("live");
    const q = await runCli(path, ["deploy", "status", "-q"]);
    expect(q.code).toBe(0);
    expect(q.out.trim()).toBe("live");
  });

  test("one row per target: a later record replaces the earlier one", async () => {
    const path = freshDbPath();
    // OB-1926: "later" is the `at`, not the call order: an older `at` would be a no-op.
    await runCli(path, ["deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service", "--sha", SHA_A, "--result", "ok", "--at", "2026-09-03T12:00:00.000Z"]);
    const rec = await runCli(path, [
      "deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service",
      "--sha", SHA_B, "--result", "rolled-back", "--at", "2026-09-03T13:00:00.000Z",
    ]);
    expect(rec.code).toBe(0);
    const rows = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as unknown[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      target: "live",
      host: "api-host",
      unit: "omnislash-web.service",
      sha: SHA_B,
      at: "2026-09-03T13:00:00.000Z",
      result: "rolled-back",
      smoke: null,
    });
  });

  test("two targets coexist (live + web-dev are separate rows)", async () => {
    const path = freshDbPath();
    await runCli(path, ["deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service", "--sha", SHA_A, "--result", "ok"]);
    await runCli(path, ["deploy", "record", "--target", "web-dev", "--host", "ob-host", "--unit", "omnislash-web-dev.service", "--sha", SHA_B, "--result", "ok"]);
    const rows = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as { target: string }[];
    expect(rows.map((r) => r.target).sort()).toEqual(["live", "web-dev"]);
  });

  test("record without --at stamps now (a no-op deploy still refreshes the row)", async () => {
    const path = freshDbPath();
    const rec = await runCli(path, ["deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service", "--sha", SHA_A, "--result", "ok"]);
    expect(rec.code).toBe(0);
    const row = (JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as { at: string }[])[0]!;
    expect(row.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  test("usage errors: unknown subcommand, missing fields, bad result", async () => {
    const path = freshDbPath();
    const unknown = await runCli(path, ["deploy", "frobnicate"]);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("unknown deploy subcommand");
    expect(unknown.err).toContain("status|record|run");
    const missing = await runCli(path, ["deploy", "record", "--target", "live"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("deploy record requires --host --unit --sha --result");
    const bad = await runCli(path, [
      "deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service",
      "--sha", SHA_A, "--result", "maybe",
    ]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("--result must be one of ok|rolled-back|refused");
  });
});

const HOST = "deploy@api-host.test";

describe("ob deploy run over ssh (636)", () => {
  useEnv({ OMNISLASH_DEPLOY_SSH_HOST: HOST, OMNISLASH_DEPLOY_TARGET: undefined });

  test("ssh argv writes an empty request file and starts the deploy unit with the sudoers line", () => {
    expect(liveDeploySshArgv(HOST)).toEqual([
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      HOST,
      "umask 077 && : > /var/lib/omnislash/deploy-request.tmp && mv /var/lib/omnislash/deploy-request.tmp /var/lib/omnislash/deploy-request && sudo -n /usr/bin/systemctl start --no-block omnislash-deploy.service",
    ]);
  });

  test("the remote command really writes the request file: empty for no pin, the pin and a newline otherwise", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deploy-request-"));
    try {
      for (const sha of [undefined, "320207e9a1b2"]) {
        // Run the remote command locally against a temp path, with the start swapped for a no-op.
        const cmd = liveDeploySshArgv(HOST, sha)
          .at(-1)!
          .replaceAll("/var/lib/omnislash/deploy-request", `${dir}/deploy-request`)
          .replace(DEPLOY_START_ARGV.join(" "), "true");
        const p = Bun.spawnSync({ cmd: ["sh", "-c", cmd] });
        expect(p.exitCode).toBe(0);
        expect(await Bun.file(`${dir}/deploy-request`).text()).toBe(sha === undefined ? "" : `${sha}\n`);
        expect(statSync(`${dir}/deploy-request`).mode & 0o777).toBe(0o600);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("--sha pins the deploy (1534)", () => {
    // Real commit ids are 40 hex; the 582 fixtures above are a character longer and would be rejected by
    // the pin's validation, which is itself worth knowing.
    const PIN_A = "320207e9a1b2c3d4e5f60718293a4b5c6d7e8f90";

    test("the pin is written to the request file, and nothing else changes", () => {
      const argv = liveDeploySshArgv(HOST, PIN_A);
      expect(argv.slice(0, -1)).toEqual(liveDeploySshArgv(HOST).slice(0, -1));
      expect(argv.at(-1)).toBe(
        `umask 077 && printf '%s\\n' ${PIN_A} > /var/lib/omnislash/deploy-request.tmp && mv /var/lib/omnislash/deploy-request.tmp /var/lib/omnislash/deploy-request && sudo -n /usr/bin/systemctl start --no-block omnislash-deploy.service`,
      );
    });

    test("--sha <sha> sends that argv and says which SHA it pinned", async () => {
      const path = freshDbPath();
      const sshCalls: string[][] = [];
      const r = await runCli(path, ["deploy", "run", "--sha", PIN_A], {
        deploySsh: (argv) => {
          sshCalls.push([...argv]);
          return { code: 0 };
        },
      });
      expect(r.code).toBe(0);
      expect(sshCalls).toEqual([[...liveDeploySshArgv(HOST, PIN_A)]]);
      expect(r.out).toContain(`omnislash deploy kicked over ssh, pinned to ${PIN_A}`);
      const j = await runCli(path, ["deploy", "run", "--sha", PIN_A, "--json"], { deploySsh: () => ({ code: 0 }) });
      expect(JSON.parse(j.out)).toEqual({ kicked: true, target: "omnislash", sha: PIN_A });
    });

    test("a short SHA is accepted; anything that is not a commit id never reaches ssh", async () => {
      const path = freshDbPath();
      const short = PIN_A.slice(0, 12);
      const ok = await runCli(path, ["deploy", "run", "--sha", short], { deploySsh: () => ({ code: 0 }) });
      expect(ok.code).toBe(0);

      let calls = 0;
      for (const bad of ["../../../etc/passwd", "HEAD", "abc", "ZZZZZZZZ", "0dfd09b; rm -rf /"]) {
        const r = await runCli(path, ["deploy", "run", "--sha", bad], {
          deploySsh: () => {
            calls += 1;
            return { code: 0 };
          },
        });
        expect(r.code, bad).toBe(2);
        expect(r.err, bad).toContain("--sha must be a commit id");
      }
      expect(calls).toBe(0);
    });
  });

  test("kicks ssh and returns without recording when ssh exits 0", async () => {
    const path = freshDbPath();
    const sshCalls: string[][] = [];
    const { result: r, spawned } = await countSpawns(() =>
      runCli(path, ["deploy", "run"], {
        deploySsh: (argv) => {
          sshCalls.push([...argv]);
          return { code: 0 };
        },
      }),
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain("omnislash deploy kicked over ssh");
    expect(sshCalls).toEqual([[...liveDeploySshArgv(HOST)]]);
    expect(spawned).toEqual([]);
    const rows = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as unknown[];
    expect(rows).toEqual([]);
  });

  test("--json on a successful kick is parseable", async () => {
    const path = freshDbPath();
    const r = await runCli(path, ["deploy", "run", "--json"], { deploySsh: () => ({ code: 0 }) });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ kicked: true, target: "omnislash" });
  });

  test("ssh failure records refused for omnislash from its last known row, leaves live alone and exits 1", async () => {
    const path = freshDbPath();
    await runCli(path, [
      "deploy", "record", "--target", "omnislash", "--host", "api-host", "--unit", "omnislash-api.service",
      "--sha", SHA_A, "--result", "ok", "--at", "2026-09-03T12:00:00.000Z",
    ]);
    await runCli(path, [
      "deploy", "record", "--target", "live", "--host", "other-host", "--unit", "other.service",
      "--sha", SHA_B, "--result", "ok", "--at", "2026-09-03T12:00:00.000Z",
    ]);
    const r = await runCli(path, ["deploy", "run"], { deploySsh: () => ({ code: 255 }) });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`ssh to ${HOST} failed`);
    expect(r.err).toContain("recorded refused for omnislash");
    const rows = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as Array<{
      target: string; host: string; unit: string; sha: string; result: string;
    }>;
    expect(rows.find((x) => x.target === "omnislash")).toMatchObject({
      host: "api-host",
      unit: "omnislash-api.service",
      sha: SHA_A,
      result: "refused",
    });
    expect(rows.find((x) => x.target === "live")).toMatchObject({ sha: SHA_B, result: "ok" });
  });

  test("ssh failure with no row for the target uses locked placeholders", async () => {
    const path = freshDbPath();
    const r = await runCli(path, ["deploy", "run"], { deploySsh: () => ({ code: 1 }) });
    expect(r.code).toBe(1);
    const row = (JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as Array<{
      target: string; host: string; unit: string; sha: string; result: string;
    }>)[0]!;
    expect(row).toMatchObject({
      target: "omnislash",
      host: LIVE_DEPLOY_UNKNOWN.host,
      unit: "omnislash-api.service",
      sha: LIVE_DEPLOY_UNKNOWN.sha,
      result: "refused",
    });
  });

  test("runLiveDeploy seam records nothing on success and the refused row for its target on failure", async () => {
    const recorded: unknown[] = [];
    const record = async (input: unknown) => {
      recorded.push(input);
    };
    const ok = await runLiveDeploy({ list: async () => [], record, ssh: () => ({ code: 0 }), host: HOST, target: "omnislash" });
    expect(ok).toEqual({ kicked: true });
    expect(recorded).toEqual([]);

    const fail = await runLiveDeploy({ list: async () => [], record, ssh: () => ({ code: 1 }), host: HOST, target: "elsewhere" });
    expect(fail.kicked).toBe(false);
    expect(recorded).toEqual([
      {
        target: "elsewhere",
        host: LIVE_DEPLOY_UNKNOWN.host,
        unit: LIVE_DEPLOY_UNKNOWN.unit,
        sha: LIVE_DEPLOY_UNKNOWN.sha,
        result: "refused",
      },
    ]);
  });
});

describe("ob deploy run over ssh: target from the env", () => {
  useEnv({ OMNISLASH_DEPLOY_SSH_HOST: HOST, OMNISLASH_DEPLOY_TARGET: "omnislash-staging" });

  test("OMNISLASH_DEPLOY_TARGET names the target the kick prints and a refusal records", async () => {
    const path = freshDbPath();
    const ok = await runCli(path, ["deploy", "run", "--json"], { deploySsh: () => ({ code: 0 }) });
    expect(JSON.parse(ok.out)).toEqual({ kicked: true, target: "omnislash-staging" });
    const r = await runCli(path, ["deploy", "run"], { deploySsh: () => ({ code: 255 }) });
    expect(r.err).toContain("recorded refused for omnislash-staging");
    const rows = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out) as Array<{ target: string }>;
    expect(rows.map((x) => x.target)).toEqual(["omnislash-staging"]);
  });
});

describe("ob deploy run over ssh: no host", () => {
  useEnv({ OMNISLASH_DEPLOY_SSH_HOST: undefined });

  test("with OMNISLASH_DEPLOY_SSH_HOST unset it exits 2 naming the env, and neither kicks nor records", async () => {
    const path = freshDbPath();
    let calls = 0;
    const r = await runCli(path, ["deploy", "run"], {
      deploySsh: () => {
        calls += 1;
        return { code: 0 };
      },
    });
    expect(r.code).toBe(2);
    expect(r.err).toContain("OMNISLASH_DEPLOY_SSH_HOST");
    expect(calls).toBe(0);
    expect(JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out)).toEqual([]);
  });
});

describe("ob deploy run over ssh: a host ssh would read as an option", () => {
  useEnv({ OMNISLASH_DEPLOY_SSH_HOST: "-oProxyCommand=true" });

  test("it exits 2 before ssh runs", async () => {
    let calls = 0;
    const r = await runCli(freshDbPath(), ["deploy", "run", "--ssh"], {
      deploySsh: () => {
        calls += 1;
        return { code: 0 };
      },
    });
    expect([r.code, calls]).toEqual([2, 0]);
    expect(r.err).toContain("OMNISLASH_DEPLOY_SSH_HOST starts with '-'");
  });
});

// The live API deploys this repo, so a pin is kicked as it is: no checkout is read and no git is asked.
describe("ob deploy run --sha kicks any commit id (store path)", () => {
  useEnv({ OMNISLASH_DEPLOY_SSH_HOST: HOST, OMNISLASH_DEPLOY_TARGET: undefined });
  const PIN = "320207e9a1b2c3d4e5f60718293a4b5c6d7e8f90";

  test("a pin that looks like one of this repo's commits is kicked", async () => {
    const path = freshDbPath();
    const set = await runCli(path, ["config", "set", "repo_checkouts", JSON.stringify({ omnislash: "/nonexistent/omnislash" })]);
    expect(set.code).toBe(0);
    const argv: string[][] = [];
    const r = await runCli(path, ["deploy", "run", "--sha", PIN], {
      deploySsh: (a) => {
        argv.push([...a]);
        return { code: 0 };
      },
    });
    expect(r.code).toBe(0);
    expect(argv).toEqual([[...liveDeploySshArgv(HOST, PIN)]]);
  });
});
