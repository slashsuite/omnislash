import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { reconciliation, type IsolatedRunner } from "../../../ops/deploy/publisher/bridge.ts";
import { publish } from "../../../ops/deploy/publisher/publisher.ts";
import { fixture, outcomes, sha } from "./deploy-reconcile-fixture.ts";

type Operator = Parameters<typeof publish>[0];
type Request = Parameters<Operator["request"]>[0];
const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});
const api = "https://api.github.com";
const repo = api + "/repos/slashsuite/omnislash";
const url = repo + "/statuses/" + sha;
const context = "omnislash/deploy/42/2";
const proof = { sha, runId: 42, attempt: 2, decision: "verified" };
const push = { repository: "slashsuite/omnislash", repositoryId: 12, workflowId: 422445647,
  ref: "refs/heads/main", event: "push", sha, runId: 42, attempt: 2 };
const owner = { login: "slashsuite", id: 11 };
const repository = { owner, id: 12, full_name: push.repository };
const permissions = { metadata: "read", statuses: "write" };
const scope = { total_count: 1, repositories: [repository] };
const selection = { repository_selection: "selected", permissions, repositories: [repository] };
const installation = { ...selection, ...scope, id: 13, account: owner, app_id: 14, suspended_at: null };
const start = Date.UTC(2026, 0, 1);
const token = { ...selection, token: "temporary", expires_at: "2026-01-01T01:00:00Z" };
const creator = { type: "Bot", id: 15 };
const success = { id: 16, url, creator, context, description: "verified", state: "success" };

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "publisher-"));
  roots.push(directory);
  const calls: Request[] = [];
  const writes: unknown[] = [];
  const statuses: unknown[] = [];
  const signatures: number[][] = [];
  const op = {
    pins: { appId: 14, installationId: 13, ownerId: 11, repositoryId: 12, botId: 15, directory },
    current: (): unknown => push,
    inventory: (): unknown => installation,
    now: () => start,
    sign(...args: number[]) { signatures.push(args); return "signed"; },
    request(req: Request) {
      calls.push(req);
      const reply = { url: req.url, redirected: false, status: req.method === "POST" ? 201 : 200, more: false };
      if (req.url === api + "/app/installations/13/access_tokens") return { ...reply, body: structuredClone(token) };
      if (req.url === api + "/installation/repositories?per_page=100") return { ...reply, body: scope };
      if (req.url === url && req.method === "POST") {
        writes.push(req.body);
        const row = { ...success, ...Object(req.body) };
        statuses.unshift(row);
        return { ...reply, body: row };
      }
      const page = Number(new URL(req.url).searchParams.get("page"));
      const offset = (page - 1) * 100;
      return { ...reply, body: statuses.slice(offset, offset + 100), more: statuses.length > offset + 100 };
    },
  } satisfies Operator;
  const run = (input: unknown = proof) => publish(op, () => input);
  return { op, run, calls, writes, signatures, statuses, directory };
}

test("only a synced result can authorize the fixed repository status", () => {
  const f = fixture();
  const h = setup();
  const failed = f.runner(`sync=os.fsync
def fail(fd):
    if os.path.samefile(fd, "output"): raise OSError("PRIVATE")
    sync(fd)
os.fsync=fail`);
  expect(publish(h.op, reconciliation(failed))).toBe("withheld");
  expect(readdirSync(f.path("output"))).toHaveLength(1);
  expect(h.signatures).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
  const fresh = f.runner();
  let reads = 0;
  expect(publish(h.op, reconciliation(bounds => { reads++; return fresh(bounds); }))).toBe("confirmed");
  expect(reads).toBe(1);
  expect(h.signatures).toEqual([[14, start / 1000 - 60, start / 1000 + 480]]);
  const list = repo + "/commits/" + sha + "/statuses?per_page=100&page=1";
  const body = { context, state: "success", description: "verified" };
  expect(h.calls).toEqual([
    { method: "POST", url: api + "/app/installations/13/access_tokens", bearer: "signed",
      body: { repository_ids: [12], permissions }, redirect: "error" },
    ...[api + "/installation/repositories?per_page=100", list, url, list].map((path): Request => ({
      method: path === url ? "POST" : "GET", url: path, bearer: "temporary", redirect: "error",
      body: path === url ? body : undefined,
    })),
  ]);
  expect(h.writes).toEqual([body]);
  expect(readFileSync(join(h.directory, sha + "-42-2"), "utf8")).toBe("verified");
  expect(publish(h.op, reconciliation(f.runner()))).toBe("confirmed");
  h.statuses.splice(0);
  expect(publish(h.op, reconciliation(f.runner()))).toBe("uncertain");
  expect(h.writes).toHaveLength(1);
});

test("only canonical bytes from a complete bounded invocation reach the operator", () => {
  const h = setup();
  const fields = { attempt: 2, decision: "verified", runId: 42, sha };
  const line = JSON.stringify(fields) + "\n";
  const clean = { stdout: Buffer.from(line), stderr: Buffer.alloc(0), exitCode: 0, signal: null,
    timedOut: false, overflow: false, eof: true };
  const seen: unknown[] = [];
  expect(reconciliation(bounds => { seen.push(bounds); return clean; })()).toEqual(proof);
  expect(seen).toEqual([{ maxBuffer: 1024, timeout: 10_000 }]);
  function reject(run: IsolatedRunner) {
    const callback = reconciliation(run);
    expect(callback()).toBeNull();
    expect(publish(h.op, callback)).toBe("withheld");
  }
  for (const bytes of ["", "null\n", "{bad", line.slice(0, -2), line.trim(), line + "\n", line + line,
    " ".repeat(1025) + line, "\ufeff" + line, line.replace("42", "42.0"), JSON.stringify(proof) + "\n",
    '{"attempt":2,' + line.slice(1), line.replace("verified", "verif\\u0069ed"),
    ...[{ raw: "PRIVATE" }, { sha: sha.toUpperCase() }, { attempt: false }, { runId: 0 },
      { decision: "constructor" }, { attempt: 2 ** 53 }].map(change => JSON.stringify({ ...fields, ...change }) + "\n"),
  ]) reject(() => ({ ...clean, stdout: Buffer.from(bytes) }));
  for (const fault of [{ stderr: Buffer.from("PRIVATE") }, { eof: false }, { exitCode: 1 }, { exitCode: null },
    { signal: "SIGKILL" }, { timedOut: true }, { overflow: true }]) reject(() => ({ ...clean, ...fault }));
  reject(() => { throw new Error("PRIVATE"); });
  expect(h.signatures).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
});

test("private errors emit nothing and a synced decision cannot override current push identity", () => {
  const f = fixture();
  const h = setup();
  const error = f.runner("config.clear()")({ maxBuffer: 1024, timeout: 10_000 });
  expect(error).toMatchObject({ exitCode: 0, eof: true });
  expect(error.stdout.byteLength + error.stderr.byteLength).toBe(0);
  for (const change of [{ sha: "b".repeat(40) }, { runId: 41 }, { attempt: 3 }]) {
    h.op.current = () => ({ ...push, ...change });
    expect(publish(h.op, reconciliation(f.runner()))).toBe("withheld");
  }
  expect(h.signatures).toHaveLength(0);
  expect(h.calls).toHaveLength(0);
});

test("only the exact current main push and closed producer vocabulary qualify", () => {
  const h = setup();
  for (const change of [{ sha: sha.toUpperCase() }, { sha: sha.slice(1) }, { runId: 0 }, { attempt: true },
    { runId: 2 ** 53 }, { attempt: 1.1 }, { runId: "42" }, { attempt: -1 },
    { decision: "superseded" }, { decision: "constructor" }, { raw: "PRIVATE" }]) {
    h.op.current = () => ({ ...push, ...change });
    expect(h.run({ ...proof, ...change })).toBe("withheld");
  }
  for (const change of [{ sha: "b".repeat(40) }, { runId: 41 }, { attempt: 3 }, { repository: "fork" },
    { repositoryId: 1 }, { event: "workflow_dispatch" }, { ref: "refs/heads/topic" }, { workflowId: 1 }]) {
    h.op.current = () => ({ ...push, ...change });
    expect(h.run()).toBe("withheld");
  }
  expect(h.calls).toHaveLength(0);
  let reads = 0;
  h.op.current = () => reads++ ? { ...push, attempt: 3 } : push;
  expect(h.run()).toBe("uncertain");
  expect(h.writes).toHaveLength(0);
});

const broader = [
  { permissions: { ...permissions, checks: "write" } }, { permissions: { statuses: "write" } },
  { permissions: { ...permissions, statuses: "read" } }, { repository_selection: "all" },
  { repositories: [repository, repository] }, { repositories: [] },
  ...[{ id: 99 }, { full_name: "fork" }, { owner: { ...owner, id: 99 } }].map(change =>
    ({ repositories: [{ ...repository, ...change }] })),
];

test("the token can have a full hour remaining after issuance latency", () => {
  const h = setup();
  const request = h.op.request;
  h.op.now = () => h.calls.length ? start + 1000 : start;
  h.op.request = req => req.url.endsWith("/access_tokens")
    ? { ...request(req), body: { ...token, expires_at: "2026-01-01T01:00:01Z" } } : request(req);
  expect(h.run()).toBe("confirmed");
});

test("configuration is captured before evidence and expiry is checked again before send", () => {
  const h = setup();
  expect(publish(h.op, () => {
    h.op.pins.botId = 99;
    h.op.pins.repositoryId = 99;
    return proof;
  })).toBe("confirmed");
  const expired = setup();
  expired.op.now = () => expired.calls.length >= 3 ? start + 3_600_000 : start;
  expect(expired.run()).toBe("uncertain");
  expect(expired.writes).toHaveLength(0);
});

test("authoritative installation scope is independent of limited token access", () => {
  const h = setup();
  for (const change of [...broader, { id: 1 }, { app_id: 1 }, { total_count: 2 }, { account: { ...owner, id: 1 } },
    { suspended_at: "today" }]) {
    h.op.inventory = () => ({ ...installation, ...change });
    expect(h.run()).toBe("withheld");
  }
  expect(h.signatures).toHaveLength(0);
  for (const change of [...broader, { token: "" }, { expires_at: "2026-01-01T00:00:00Z" },
    { expires_at: "2026-01-01T01:00:01Z" }]) {
    const t = setup();
    const request = t.op.request;
    t.op.request = req => req.url.endsWith("/access_tokens")
      ? { ...request(req), body: { ...token, ...change } } : request(req);
    expect(t.run()).toBe("withheld");
    expect(t.calls).toHaveLength(1);
  }
});

test("no redirect, substitution, incomplete scope or private error can authorize a write", () => {
  for (const change of [{ more: true }, { body: { ...scope, total_count: 2 } }, { body: { ...scope, repositories: [] } },
    { status: 302 }, { redirected: true }, { url: "https://example.invalid" }]) {
    const h = setup();
    const request = h.op.request;
    h.op.request = req => ({ ...request(req), ...(req.url.includes("/installation/") ? change : {}) });
    expect(h.run()).toBe("withheld");
    expect(h.writes).toHaveLength(0);
  }
  const h = setup();
  h.op.request = () => { throw new Error("PRIVATE"); };
  expect(h.run()).toBe("withheld");
  expect(publish(h.op, () => { throw new Error("PRIVATE"); })).toBe("withheld");
});

const other = (id: number) => ({ id, context: "unrelated" });
test("newest exact context wins even across pages, before creator validation", () => {
  for (const change of [{ creator: { ...creator, id: 1 } }, { creator: { ...creator, type: "User" } },
    { url: "elsewhere" }, { state: "pending" }, { state: "failure", description: "smoke-failed" },
    { target_url: "private" }, { description: "unknown" }, { id: "16" }]) {
    const h = setup();
    h.statuses.push(...Array.from({ length: 100 }, (_, i) => other(i + 100)), { ...success, ...change }, { ...success, id: 17 });
    expect(h.run()).toBe("withheld");
    expect(h.writes).toHaveLength(0);
  }
  const h = setup();
  h.statuses.push({ ...success, id: 18, context: context + "0" });
  expect(h.run()).toBe("confirmed");
  expect(h.run()).toBe("confirmed");
  expect(h.writes).toHaveLength(1);
});

test("malformed, repetitive, shortened or exhausted pages cannot prove absence", () => {
  for (const body of [null, [{}], [other(1), other(1)], [other(0)], Array.from({ length: 101 }, (_, i) => other(i + 1)), []]) {
    const h = setup();
    const request = h.op.request;
    h.op.request = req => req.url.includes("/commits/") ? { ...request(req), body, more: body?.length === 0 } : request(req);
    expect(h.run()).toBe("withheld");
    expect(h.writes).toHaveLength(0);
  }
  const h = setup();
  h.statuses.push(...Array.from({ length: 1000 }, (_, i) => other(i + 1)));
  expect(h.run()).toBe("withheld");
  expect(h.calls).toHaveLength(12);
  expect(h.writes).toHaveLength(0);
});

test("interruption before send leaves an irrevocable reservation, including a zero-byte intent", () => {
  const h = setup();
  const marker = join(h.directory, sha + "-42-2");
  writeFileSync(marker, "");
  expect(h.run()).toBe("uncertain");
  expect(readFileSync(marker, "utf8")).toBe("");
  expect(h.writes).toHaveLength(0);
  const unsafe = setup();
  chmodSync(unsafe.directory, 0o755);
  expect(unsafe.run()).toBe("uncertain");
  expect(unsafe.writes).toHaveLength(0);
});

test("a concurrent publisher cannot write during the reserved send", () => {
  const h = setup();
  const f = fixture();
  const request = h.op.request;
  let concurrent: string | undefined;
  h.op.request = req => {
    if (req.url === url) concurrent = publish({ ...h.op, request }, reconciliation(f.runner()));
    return request(req);
  };
  expect(publish(h.op, reconciliation(f.runner()))).toBe("confirmed");
  expect(concurrent).toBe("uncertain");
  expect(h.writes).toHaveLength(1);
});

test("lost, invalid and delayed receipts permit only readback across restarts", () => {
  for (const fault of ["lost", "wrong-id", "wrong-bot", "delay", "redirect"]) {
    const h = setup();
    const request = h.op.request;
    h.op.request = req => {
      const reply = request(req);
      if (req.url !== url) return reply;
      if (fault === "lost") throw new Error("PRIVATE");
      if (fault === "wrong-id") return { ...reply, body: { ...success, id: 19 } };
      if (fault === "wrong-bot") return { ...reply, body: { ...success, creator: owner } };
      if (fault === "delay") h.statuses.splice(0);
      return { ...reply, redirected: fault === "redirect" };
    };
    expect(h.run()).toBe("uncertain");
    h.statuses.splice(0);
    expect(publish({ ...h.op, request }, () => proof)).toBe("uncertain");
    h.statuses.push(success);
    expect(h.run()).toBe("confirmed");
    expect(h.writes).toHaveLength(1);
  }
});

async function verify(rows: unknown[], result: string) {
  const ci = Bun.YAML.parse(await Bun.file(join(import.meta.dir, "../../../.github/workflows/ci.yml")).text()) as {
    jobs: { "deploy-smoke": { steps: [{ run: string }] } };
  };
  const proc = { env: { GITHUB_SHA: sha, GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "2",
    TOKEN: "synthetic", BOT_ID: "15" }, exitCode: 0 };
  const logs: string[] = [];
  await runInNewContext(ci.jobs["deploy-smoke"].steps[0].run, {
    process: proc, console: { log: (line: string) => logs.push(line) },
    AbortSignal, fetch: () => ({ status: 200, headers: new Headers(), json: () => rows }),
  });
  expect(logs).toEqual([`SHA ${sha} run 42 attempt 2 result ${result}`]);
  expect(proc.exitCode).toBe(result === "verified" ? 0 : 1);
}

test("only verified passes the disabled hosted step with actual reconciler output", async () => {
  for (const { f, decision } of [{ f: fixture(), decision: "verified" }, ...outcomes()]) {
    const h = setup();
    expect(publish(h.op, reconciliation(f.runner()))).toBe("confirmed");
    expect(h.writes).toHaveLength(1);
    await verify(h.statuses, decision);
    if (decision === "verified") {
      await verify([{ ...success, id: 17, creator: { ...creator, id: 99 } }, ...h.statuses], "invalid-evidence");
    }
  }
});
