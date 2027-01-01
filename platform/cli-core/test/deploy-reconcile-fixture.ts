import { afterEach, expect } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { IsolatedRunner } from "../../../ops/deploy/publisher/bridge.ts";

const script = resolve(import.meta.dir, "../../../ops/deploy/evidence/reconcile.py");
export const sha = "a".repeat(40), previous = "b".repeat(40), invocationId = "c".repeat(32);
export const requestId = "12345678-abcd-4000-8000-123456789abc";
export const unit = "omnislash-deploy.service", time = "2026-01-01T12:00:00.987Z";
export const empty = { build: null, decisionAt: null, journey: null, recording: null, startedAt: null, finishedAt: null };
export const pass = { build: "pass", decisionAt: time, journey: "pass", recording: "recorded", startedAt: time, finishedAt: time };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const driver = `
import runpy, sys, os, json, datetime, fcntl
uid = os.geteuid()
config = dict(listener=os.path.abspath("listener"), state=os.path.abspath("state"),
              manager=os.path.abspath("manager"), output=os.path.abspath("output"),
              owner=uid, recorder=uid, now=datetime.datetime.fromtimestamp(1767268810, datetime.timezone.utc),
              journal=[sys.executable,"-I","-c",open("reader").read()])
`;

const direct = driver + `
module = runpy.run_path(sys.argv[1])
exec(sys.argv[3])
print(json.dumps(module["reconcile"](sys.argv[2], **config)))
`;

const isolated = driver + `
sys.path.insert(0, os.path.dirname(os.path.dirname(sys.argv[1])))
from evidence.bridge import reconcile_bytes
exec(sys.argv[3])
sys.stdout.buffer.write(reconcile_bytes(sys.argv[2], **config))
`;

export function fixture(exit = 0, outcome = "pass") {
  const root = mkdtempSync(join(tmpdir(), "reconcile-"));
  roots.push(root);
  const path = (name: string) => join(root, name);
  for (const name of ["listener", "state", "manager", "output", "state/deploy-claims", "state/deploy-results"]) {
    mkdirSync(path(name), { mode: 0o700 });
  }
  function put(name: string, value: unknown) {
    writeFileSync(path(name), typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
  }
  const reservation = "listener/" + sha, claim = "state/deploy-claims/" + requestId;
  const receipt = "state/deploy-results/" + requestId + ".json", manager = "manager/" + invocationId + ".json";
  const result = "output/" + sha + "-42-2.json";
  const request = { version: 1, requestId, sha };
  const push = { ...request, state: "accepted", source: "push", time, runId: 42, attempt: 2 };
  const record = { version: 1, unit, invocationId, exitCode: "exited", exitStatus: exit,
    serviceResult: exit === 1 ? "exit-code" : "success", recordedAt: time.slice(0, 19) + "Z" };
  const data = { version: 1, requestId, invocationId, requestedSha: sha, resolvedSha: sha, servingSha: sha,
    target: "omnislash", unit, startedAt: time, finishedAt: time, exit, outcome,
    candidate: { sha, ...pass }, recovery: { outcome: "none", sha: null, ...empty } };
  const row = { __REALTIME_TIMESTAMP: "1767268800987000", _SYSTEMD_UNIT: unit, _SYSTEMD_INVOCATION_ID: invocationId,
    MESSAGE: `deploy-complete request=${requestId} exit=${exit}` };
  const line = JSON.stringify(row) + "\n";
  put("listener/lock", "");
  put(reservation, push);
  put(claim, request);
  put(receipt, data);
  put(manager, record);
  put("journal", line);
  put("reader", `import sys
assert sys.argv[1:] == ["--no-pager","--quiet","--output=json","--output-fields=MESSAGE,_SYSTEMD_UNIT,_SYSTEMD_INVOCATION_ID",
  "--since=@1767268800","--until=@1767268811","_SYSTEMD_UNIT=${unit}","_SYSTEMD_INVOCATION_ID=${invocationId}"]
sys.stdout.buffer.write(open("journal", "rb").read())`);
  function runner(inject = ""): IsolatedRunner {
    return bounds => {
      const p = Bun.spawnSync(["/usr/bin/python3", "-I", "-B", "-c", isolated, script, sha, inject], {
        ...bounds, cwd: root, env: {}, stdin: "ignore", killSignal: "SIGKILL",
      });
      const timedOut = p.exitedDueToTimeout !== false;
      const overflow = p.exitedDueToMaxBuffer !== false;
      return {
        exitCode: p.exitCode, signal: p.signalCode ?? null, eof: p.success && !timedOut && !overflow,
        timedOut, overflow,
        stdout: p.stdout, stderr: p.stderr,
      };
    };
  }
  function run(decision: string | null, inject = "", pin = sha) {
    const p = Bun.spawnSync(["python3", "-I", "-c", direct, script, pin, inject], { cwd: root });
    expect(p.stderr.toString()).toBe("");
    expect(p.exitCode).toBe(0);
    const expected = decision && { sha, runId: 42, attempt: 2, decision };
    const parsed: unknown = JSON.parse(p.stdout.toString());
    expect(parsed).toEqual(expected);
    if (decision) {
      expect(JSON.parse(readFileSync(path(result), "utf8"))).toEqual(expected);
      expect(readdirSync(path("output"))).toEqual([result.slice(7)]);
      expect(readFileSync(path(reservation), "utf8")).toBe(JSON.stringify(push));
    }
    return parsed;
  }
  function reject(inject = "") {
    run(null, inject);
    expect(readdirSync(path("output"))).toEqual([]);
  }
  return { path, put, reservation, claim, receipt, manager, result, push, record, data, row, line, run, runner, reject };
}


export function* outcomes() {
  // Fixed descriptions from the hosted push check. Recovery still fails the candidate.
  for (const [decision, outcome, recovery] of [
    ["stale-pin", "stale", "none"], ["deploy-failed", "setup-error", "failed"],
    ["deploy-failed", "setup-error", "checkout"], ["smoke-failed", "failed", "unsafe"],
    ["recovery-failed", "failed", "failed"], ["recovery-verified", "failed", "verified"],
    ["unresolved", "unverified", "none"],
  ] as const) {
    const f = fixture(outcome === "stale" ? 3 : 1, outcome);
    const candidate = outcome === "failed" ? { ...pass, journey: "fail", recording: "failed" }
      : outcome === "unverified" ? { ...pass, journey: "error" }
      : { ...empty, decisionAt: recovery === "checkout" ? null : time };
    const resolvedSha = outcome === "stale" ? previous : sha;
    const servingSha = recovery === "verified" ? previous : ["failed", "unverified"].includes(outcome) ? sha : null;
    const restored = recovery === "verified" ? pass : { ...empty, decisionAt: recovery === "checkout" ? time : null };
    f.put(f.receipt, { ...f.data, resolvedSha, servingSha, candidate: { sha: resolvedSha, ...candidate },
      recovery: { outcome: recovery, sha: recovery === "none" ? null : previous, ...restored } });
    yield { f, decision };
  }
}
