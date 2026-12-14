import { describe, expect, test } from "bun:test";
import { freshDbPath, runCli } from "./helpers.ts";

const certRow = (out: string) => out.split("\n").find((l) => l.startsWith("cert-renew")) ?? "";

describe("ob jobs record", () => {
  test("--started then --ok reads ok with a last success", async () => {
    const db = freshDbPath();
    expect((await runCli(db, ["jobs", "record", "cert-renew", "--started"])).code).toBe(0);
    expect((await runCli(db, ["jobs", "record", "cert-renew", "--ok"])).code).toBe(0);
    const row = certRow((await runCli(db, ["jobs"])).out);
    expect(row).toMatch(/^cert-renew\s+ok\s+last success \d{4}-/);
  });

  test("three --failed read failing at the default threshold", async () => {
    const db = freshDbPath();
    for (let i = 0; i < 3; i++) {
      expect((await runCli(db, ["jobs", "record", "cert-renew", "--failed", "--error", "x"])).code).toBe(0);
    }
    const res = await runCli(db, ["jobs", "--json"]);
    const job = (JSON.parse(res.out) as { job: string; state: string; consecutive_failures: number; last_error: string | null }[]).find((r) => r.job === "cert-renew");
    expect(job?.state).toBe("failing");
    expect(job?.consecutive_failures).toBe(3);
    expect(job?.last_error).toBe("x");
    expect(certRow((await runCli(db, ["jobs"])).out)).toContain("3 fail(s) in a row");
  });

  test("--started twice with no result counts one unfinished run", async () => {
    const db = freshDbPath();
    await runCli(db, ["jobs", "record", "cert-renew", "--started"]);
    await Bun.sleep(5);
    await runCli(db, ["jobs", "record", "cert-renew", "--started"]);
    expect(certRow((await runCli(db, ["jobs"])).out)).toContain("1 unfinished run(s) in a row");
  });

  test.each([
    [["nosuch", "--ok"], /declared jobs are .*cert-renew/],
    [["cert-renew"], /exactly one of --started, --ok, --failed/],
    [["cert-renew", "--ok", "--failed"], /exactly one of/],
    [["cert-renew", "--ok", "--error", "x"], /--error goes with --failed only/],
    [[], /requires a <job>/],
  ])("refuses %p with exit 2", async (args, msg) => {
    const res = await runCli(freshDbPath(), ["jobs", "record", ...(args as string[])]);
    expect(res.code).toBe(2);
    expect(res.err).toMatch(msg as RegExp);
  });
});
