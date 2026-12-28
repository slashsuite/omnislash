import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { until } from "../../../apps/cli/test/helpers.ts";

// The cap runner that replaces `timeout -k 10 <cap>` inside a TaskSlash job. Each run starts detached, in a
// process group of its own, so the group signal at the cap never reaches bun test.
const RUNNER = join(import.meta.dir, "../src/cap-run.ts");
const temps: string[] = [];
afterEach(() => {
  for (const p of temps.splice(0)) rmSync(p, { force: true });
});
function temp(name: string): string {
  const p = join(tmpdir(), `cap-run-${randomUUID()}-${name}`);
  temps.push(p);
  return p;
}

function run(capS: number, command: string[], graceMs?: number) {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  if (graceMs) env.OB_LEASE_RUN_GRACE_MS = String(graceMs);
  else delete env.OB_LEASE_RUN_GRACE_MS;
  return Bun.spawn([process.execPath, RUNNER, String(capS), "--", ...command], {
    env,
    detached: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

// -x: only a process whose whole command line is the pattern, never the runner or sh that names it.
const alive = (pattern: string) => Bun.spawnSync(["pgrep", "-xf", pattern]).exitCode === 0;

describe("cap runner", () => {
  test("passes the command's exit code through", async () => {
    expect(await run(60, ["true"]).exited).toBe(0);
    expect(await run(60, ["sh", "-c", "exit 3"]).exited).toBe(3);
  });

  test("a command that ends on the SIGTERM at the cap gives 124", async () => {
    const t0 = Date.now();
    const p = run(1, ["sleep", "30"]);
    expect(await p.exited).toBe(124);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_000);
  });

  test("a command that ignores SIGTERM is killed after the grace, and the runner dies with it", async () => {
    const ready = temp("ready");
    const p = run(1, ["sh", "-c", `trap '' TERM; touch '${ready}'; while :; do sleep 0.1; done`], 500);
    expect(await p.exited).toBe(137);
    expect(p.signalCode).toBe("SIGKILL");
    expect(existsSync(ready)).toBe(true);
  }, 20_000);

  test("a grandchild is TERMed at the cap and is gone after the grace", async () => {
    const n = 60 + Math.floor(Math.random() * 1_000);
    const pattern = `sleep ${n}.25`;
    const p = run(1, ["sh", "-c", `${pattern} & wait`], 500);
    try {
      expect(await until(() => alive(pattern), 5_000)).toBe(true);
      expect(await p.exited).toBe(124);
      expect(await until(() => !alive(pattern), 2_000)).toBe(true);
    } finally {
      Bun.spawnSync(["pkill", "-xf", pattern]);
    }
  }, 20_000);

  test("a SIGTERM to the runner reaches the command, and the runner exits with the command's code", async () => {
    const ready = temp("ready");
    const p = run(60, ["sh", "-c", `trap 'exit 7' TERM; touch '${ready}'; while :; do sleep 0.1; done`]);
    expect(await until(() => existsSync(ready), 5_000)).toBe(true);
    p.kill("SIGTERM");
    expect(await p.exited).toBe(7);
  }, 20_000);

  test("a command that is not found gives 127", async () => {
    const p = run(60, [`no-such-command-${randomUUID()}`]);
    expect(await p.exited).toBe(127);
  });

  test("a command that is not executable gives 126", async () => {
    const script = temp("noexec.sh");
    await Bun.write(script, "#!/bin/sh\necho hi\n");
    expect(await run(60, [script]).exited).toBe(126);
  });
});
