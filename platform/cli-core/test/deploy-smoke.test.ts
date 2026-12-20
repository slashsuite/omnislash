// `ob deploy smoke record` and the smoke column of `ob deploy status`, in local (sqlite) mode, as an API
// client against a stubbed transport, and against the real endpoints over a real (embedded) Postgres.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderCommandHelp } from "../../../apps/cli/src/cli.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import type { ApiRequest, ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { SMOKE_REPORT_MAX_BYTES } from "../../../apps/cli/src/commands/deploy.ts";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { cliDocs } from "../../../apps/cli/test/support/cli-docs.ts";

const SHA_A = "320207e9a1b2c3d4e5f60718293a4b5c6d7e8f901";
const SHA_B = "0dfd09b9c8d7e6f5a4b3c2d1e0f1029384756aabb";
const T1 = "2026-12-20T10:00:00.000Z";
const T2 = "2026-12-20T11:00:00.000Z";

function reportFile(body: string): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "deploy-smoke-"));
  const f = join(dir, "report.json");
  writeFileSync(f, body);
  return f;
}

const deployRow = (sha: string, result = "ok") => ["deploy", "record", "--target", "live", "--host", "api-host", "--unit", "omnislash-web.service", "--sha", sha, "--result", result];
const smoke = (sha: string, result: string, ...rest: string[]) => ["deploy", "smoke", "record", "--target", "live", "--sha", sha, "--result", result, ...rest];

describe("ob deploy smoke record (local)", () => {
  test("redeploying the same revision invalidates a pass even if recording fails", async () => {
    const path = freshDbPath();
    const status = async () => JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out)[0];
    await runCli(path, [...deployRow(SHA_A), "--at", T1]);
    await runCli(path, smoke(SHA_A, "pass", "--at", T1));
    expect((await status()).smoke.verified).toBe(true);
    await runCli(path, [...deployRow(SHA_A), "--at", T2]);
    expect((await runCli(path, smoke(SHA_A, "error", "--report-file", reportFile("").concat(".missing")))).code).toBe(2);
    expect(await status()).toMatchObject({ result: "ok", at: T2, smoke: null });
    expect((await runCli(path, ["deploy", "status"])).out).toContain("not verified");
    await runCli(path, smoke(SHA_A, "pass", "--at", T2));
    expect((await status()).smoke.verified).toBe(true);
    expect((await runCli(path, ["deploy", "status"])).out).not.toContain("not verified");
  });

  test("refusal and rollback cannot revive an old pass after same-SHA redeployment", async () => {
    const path = freshDbPath();
    await runCli(path, [...deployRow(SHA_A), "--at", T1]);
    await runCli(path, smoke(SHA_A, "pass", "--at", T1));
    await runCli(path, [...deployRow(SHA_A), "--at", T2]);
    for (const [result, hour] of [["refused", 12], ["rolled-back", 13]] as const) {
      await runCli(path, [...deployRow(SHA_A, result), "--at", `2026-12-20T${hour}:00:00Z`]);
      const status = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out)[0];
      expect(status).toMatchObject({ result, smoke: null });
      expect((await runCli(path, ["deploy", "status"])).out).toContain("not verified");
    }
  });

  test("each result records and status reads it for the served sha", async () => {
    const path = freshDbPath();
    await runCli(path, [...deployRow(SHA_A), "--at", T1]);
    const none = await runCli(path, ["deploy", "status"]);
    expect(none.out).toMatch(/not verified$/m);
    expect(JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out)[0].smoke).toBeNull();

    const cases: [string, string[], string][] = [
      ["fail", ["--step", "login"], "not verified (fail: login)"],
      ["error", [], "not verified (error)"],
      ["skipped", ["--step", "no-chrome"], "not verified (skipped: no-chrome)"],
      ["pass", [], "verified"],
    ];
    let minute = 10;
    for (const [result, extra, shown] of cases) {
      const at = `2026-12-20T10:${minute++}:00.000Z`;
      const rec = await runCli(path, smoke(SHA_A, result, ...extra, "--at", at));
      expect(rec.code).toBe(0);
      expect(rec.out).toContain(`recorded smoke ${result}`);
      const st = await runCli(path, ["deploy", "status"]);
      expect(st.out).toMatch(new RegExp(`${shown.replace(/[()]/g, "\\$&")}$`, "m"));
      const j = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out)[0];
      expect(j.smoke).toEqual({ result, failed_step: extra[1] ?? null, at, verified: result === "pass" });
    }
  });

  test("a fail row only, then a pass row: not verified (fail: <step>), then verified", async () => {
    const path = freshDbPath();
    await runCli(path, [...deployRow(SHA_A), "--at", T1]);
    await runCli(path, smoke(SHA_A, "fail", "--step", "report", "--at", T1));
    expect((await runCli(path, ["deploy", "status"])).out).toContain("not verified (fail: report)");
    await runCli(path, smoke(SHA_A, "pass", "--at", T2));
    const st = await runCli(path, ["deploy", "status"]);
    expect(st.out).toMatch(/ verified$/m);
    expect(st.out).not.toContain("not verified");
  });

  test("a smoke row for another sha does not verify the served one, and a fail never changes the deploy row", async () => {
    const path = freshDbPath();
    await runCli(path, [...deployRow(SHA_A), "--at", T1]);
    await runCli(path, smoke(SHA_B, "pass"));
    await runCli(path, smoke(SHA_A, "fail", "--step", "login"));
    const j = JSON.parse((await runCli(path, ["deploy", "status", "--json"])).out)[0];
    expect(j.result).toBe("ok");
    expect(j.sha).toBe(SHA_A);
    expect(j.smoke.verified).toBe(false);
  });

  test("an older --at for the same target and sha is a no-op", async () => {
    const path = freshDbPath();
    await runCli(path, [...deployRow(SHA_A), "--at", T1]);
    await runCli(path, smoke(SHA_A, "pass", "--at", T2));
    const old = await runCli(path, smoke(SHA_A, "fail", "--step", "login", "--at", T1));
    expect(old.code).toBe(0);
    expect(old.out).toContain("ignored: the smoke row for live @ 320207e9 is newer (pass");
    expect((await runCli(path, ["deploy", "status"])).out).toMatch(/ verified$/m);
  });

  test("a write without --at that loses to a newer row with the same result says it was ignored", async () => {
    const path = freshDbPath();
    await runCli(path, smoke(SHA_A, "pass", "--at", "2999-01-01T00:00:00.000Z"));
    const r = await runCli(path, smoke(SHA_A, "pass"));
    expect(r.out).toContain("ignored: the smoke row for live @ 320207e9 is newer");
  });

  test("a pass with --step is refused", async () => {
    const r = await runCli(freshDbPath(), smoke(SHA_A, "pass", "--step", "login"));
    expect(r.code).toBe(2);
    expect(r.err).toContain("a pass takes none");
  });

  test("skipped with a blank --step is refused", async () => {
    const r = await runCli(freshDbPath(), smoke(SHA_A, "skipped", "--step", " "));
    expect(r.code).toBe(2);
  });

  test("the report cap counts bytes, not characters", async () => {
    const path = freshDbPath();
    const exact = "x".repeat(SMOKE_REPORT_MAX_BYTES);
    expect((await runCli(path, [...smoke(SHA_A, "pass"), "--report-file", reportFile(exact)])).code).toBe(0);
    // 8193 two-byte characters: under the cap in characters, over it in bytes
    const wide = "é".repeat(SMOKE_REPORT_MAX_BYTES / 2 + 1);
    expect((await runCli(path, [...smoke(SHA_A, "pass"), "--report-file", reportFile(wide)])).code).toBe(2);
  });

  test("skipped without --step is refused", async () => {
    const path = freshDbPath();
    const r = await runCli(path, smoke(SHA_A, "skipped"));
    expect(r.code).toBe(2);
    expect(r.err).toContain("--result skipped needs --step");
  });

  test("an unknown result and missing flags are refused", async () => {
    const path = freshDbPath();
    expect((await runCli(path, smoke(SHA_A, "maybe"))).err).toContain("--result must be one of pass|fail|error|skipped");
    const missing = await runCli(path, ["deploy", "smoke", "record", "--target", "live"]);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("requires --sha --result");
  });

  test("the report file is stored, and one over 16 KB is refused", async () => {
    const path = freshDbPath();
    const ok = await runCli(path, [...smoke(SHA_A, "fail", "--step", "report"), "--report-file", reportFile('{"result":"fail"}'), "--json"]);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out).report).toBe('{"result":"fail"}');
    const big = await runCli(path, [...smoke(SHA_A, "pass"), "--report-file", reportFile("x".repeat(SMOKE_REPORT_MAX_BYTES + 1))]);
    expect(big.code).toBe(2);
    expect(big.err).toContain(`the most it may be is ${SMOKE_REPORT_MAX_BYTES}`);
  });

  test("help and docs name the command", () => {
    expect(renderCommandHelp("deploy")).toContain("deploy smoke record");
    expect(cliDocs()).toContain("deploy smoke record");
  });
});

// ── API client: stubbed transport ────────────────────────────────────────────────────────────────────

const BASE = "https://ob.example.test";

function stub(answers: Record<string, unknown>): { transport: ApiTransport; calls: ApiRequest[] } {
  const calls: ApiRequest[] = [];
  const transport: ApiTransport = async (req) => {
    calls.push(req);
    const key = `${req.method} ${req.url.slice((BASE + OB_API_PREFIX).length).split("?")[0]}`;
    if (!(key in answers)) return { status: 404, body: JSON.stringify({ error: { code: "unknown_endpoint", message: key } }) };
    return { status: 200, body: JSON.stringify(answers[key]) };
  };
  return { transport, calls };
}
const api = (s: { transport: ApiTransport }) => ({ api: { base: BASE, token: "test-token", transport: s.transport } });

const LIVE = { target: "live", host: "api-host", unit: "omnislash-web.service", sha: SHA_A, at: T1, result: "ok" };

describe("ob deploy smoke record (API client)", () => {
  test("POSTs /deploys/smoke with the report text and prints the stored row", async () => {
    const stored = { target: "live", sha: SHA_A, result: "fail", failed_step: "login", report: "{}", at: T1 };
    const s = stub({ "POST /deploys/smoke": { smoke: stored, applied: true } });
    const r = await runCli(freshDbPath(), [...smoke(SHA_A, "fail", "--step", "login", "--at", T1), "--report-file", reportFile("{}")], api(s));
    expect(r.code).toBe(0);
    expect(r.out).toContain("recorded smoke fail (login) for live @ 320207e9");
    expect(JSON.parse(s.calls[0]!.body!)).toEqual({ target: "live", sha: SHA_A, result: "fail", step: "login", report: "{}", at: T1 });
  });

  test("skipped without --step and an oversize report are refused before the wire", async () => {
    const s = stub({});
    expect((await runCli(freshDbPath(), smoke(SHA_A, "skipped"), api(s))).code).toBe(2);
    expect((await runCli(freshDbPath(), [...smoke(SHA_A, "pass"), "--report-file", reportFile("x".repeat(SMOKE_REPORT_MAX_BYTES + 1))], api(s))).code).toBe(2);
    expect(s.calls).toHaveLength(0);
  });

  test("status shows the smoke column, and a host that sends no smoke reads as not verified", async () => {
    const fail = { result: "fail", failed_step: "login", at: T1, verified: false };
    const s = stub({ "GET /deploys": { deploys: [{ ...LIVE, smoke: fail }, { ...LIVE, target: "web-dev" }] } });
    const r = await runCli(freshDbPath(), ["deploy", "status"], api(s));
    expect(r.out).toMatch(/^live .*not verified \(fail: login\)$/m);
    expect(r.out).toMatch(/^web-dev .*not verified$/m);
    const j = JSON.parse((await runCli(freshDbPath(), ["deploy", "status", "--json"], api(s))).out);
    expect(j[0].smoke).toEqual(fail);
    expect(j[1].smoke).toBeNull();
  });
});

// ── SERVER half: the real endpoints over a real (embedded) Postgres ─────────────────────────────────

const TOKEN_S = "a-test-bearer-token-that-is-long-enough";

async function withApi(fn: (call: (path: string, body?: unknown) => Promise<{ status: number; body: any }>) => Promise<void>): Promise<void> {
  const lease = await leaseRealPgDb();
  const store: Store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  const handler = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN_S, path: "/nowhere/.ob_api_token", reason: null, message: null }),
  });
  const call = async (path: string, body?: unknown) => {
    const res = await handler(
      new Request(`${BASE}${OB_API_PREFIX}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${TOKEN_S}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    const text = await res.text();
    return { status: res.status, body: text.length > 0 ? JSON.parse(text) : null };
  };
  try {
    await fn(call);
  } finally {
    await store.close();
    await lease.release();
  }
}

describe("POST /deploys/smoke and GET /deploys smoke (real Postgres)", () => {
  test("records each rule the CLI has, and status reads the served sha's row", async () => {
    await withApi(async (call) => {
      expect((await call("/deploys", { target: "live", host: "api-host", unit: "u", sha: SHA_A, result: "ok", at: T1 })).status).toBe(201);
      expect((await call("/deploys")).body.deploys[0].smoke).toBeNull();

      const fail = await call("/deploys/smoke", { target: "live", sha: SHA_A, result: "fail", step: "login", report: "{}", at: T1 });
      expect(fail.status).toBe(201);
      expect(fail.body.applied).toBe(true);
      expect(fail.body.smoke).toEqual({ target: "live", sha: SHA_A, result: "fail", failed_step: "login", report: "{}", at: T1 });
      expect((await call("/deploys")).body.deploys[0].smoke).toEqual({ result: "fail", failed_step: "login", at: T1, verified: false });

      const pass = await call("/deploys/smoke", { target: "live", sha: SHA_A, result: "pass", at: T2 });
      expect(pass.body.smoke.result).toBe("pass");
      expect((await call("/deploys")).body.deploys[0].smoke.verified).toBe(true);

      // older at: no-op, the stored pass stands
      const older = await call("/deploys/smoke", { target: "live", sha: SHA_A, result: "error", at: T1 });
      expect(older.status).toBe(201);
      expect(older.body.smoke.result).toBe("pass");
      expect(older.body.applied).toBe(false);

      expect((await call("/deploys/smoke", { target: "live", sha: SHA_A, result: "skipped" })).status).toBe(400);
      expect((await call("/deploys/smoke", { target: "live", sha: SHA_A, result: "maybe" })).status).toBe(400);
      const big = await call("/deploys/smoke", { target: "live", sha: SHA_A, result: "pass", report: "x".repeat(SMOKE_REPORT_MAX_BYTES + 1) });
      expect(big.status).toBe(400);
      const skipped = await call("/deploys/smoke", { target: "live", sha: SHA_B, result: "skipped", step: "manual-check" });
      expect(skipped.body.smoke.failed_step).toBe("manual-check");
    });
  });
});
