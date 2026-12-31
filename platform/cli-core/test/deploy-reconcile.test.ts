import { afterEach, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "../../../ops/deploy/evidence/reconcile.py");
const sha = "a".repeat(40), previous = "b".repeat(40), invocationId = "c".repeat(32);
const requestId = "12345678-abcd-4000-8000-123456789abc";
const unit = "omnislash-deploy.service", time = "2026-01-01T12:00:00.987Z";
const empty = { build: null, decisionAt: null, journey: null, recording: null, startedAt: null, finishedAt: null };
const pass = { build: "pass", decisionAt: time, journey: "pass", recording: "recorded", startedAt: time, finishedAt: time };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const driver = `
import runpy, sys, os, json, datetime, fcntl
module = runpy.run_path(sys.argv[1])
uid = os.geteuid()
config = dict(listener=os.path.abspath("listener"), state=os.path.abspath("state"),
              manager=os.path.abspath("manager"), output=os.path.abspath("output"),
              owner=uid, recorder=uid, now=datetime.datetime.fromtimestamp(1767268810, datetime.timezone.utc),
              journal=[sys.executable,"-I","-c",open("reader").read()])
exec(sys.argv[3])
print(json.dumps(module["reconcile"](sys.argv[2], **config)))
`;

function fixture(exit = 0, outcome = "pass") {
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
  function run(decision: string | null, inject = "", pin = sha) {
    const p = Bun.spawnSync(["python3", "-I", "-c", driver, script, pin, inject], { cwd: root });
    expect(p.stderr.toString()).toBe("");
    expect(p.exitCode).toBe(0);
    const expected = decision && { sha, runId: 42, attempt: 2, decision };
    expect(JSON.parse(p.stdout.toString())).toEqual(expected);
    if (decision) {
      expect(JSON.parse(readFileSync(path(result), "utf8"))).toEqual(expected);
      expect(readdirSync(path("output"))).toEqual([result.slice(7)]);
      expect(readFileSync(path(reservation), "utf8")).toBe(JSON.stringify(push));
    }
  }
  function reject(inject = "") {
    run(null, inject);
    expect(readdirSync(path("output"))).toEqual([]);
  }
  return { path, put, reservation, claim, receipt, manager, result, push, record, data, row, line, run, reject };
}

test("equal phase times and a whole-second manager capture survive restart and late arrivals", () => {
  for (const missing of ["manager", "receipt", "claim", "journal"] as const) {
    const f = fixture();
    const name = f.path(missing === "journal" ? missing : f[missing]);
    renameSync(name, name + ".later");
    f.reject();
    renameSync(name + ".later", name);
    f.run("verified");
    f.run("verified");
  }
});

test("only producer-shaped terminal outcomes reach the hosted vocabulary", () => {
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
    f.run(decision);
  }
});

test("inconsistent candidate, rollback and restoration evidence never proves a decision", () => {
  const f = fixture(1, "failed");
  const failed = { ...f.data, candidate: { ...pass, sha, journey: "fail" }, servingSha: previous,
    recovery: { ...pass, sha: previous, outcome: "verified" } };
  for (const change of [
    { servingSha: sha }, { outcome: "setup-error" }, { candidate: { ...failed.candidate, journey: "error" } },
    { recovery: { ...failed.recovery, sha }, servingSha: sha },
    ...[{ build: "failed" }, { recording: "failed" }, { startedAt: "2026-01-01T12:00:00.986Z" },
      { journey: "missing" }, { outcome: "failed" }].map(item => ({ recovery: { ...failed.recovery, ...item } })),
    { candidate: { ...empty, decisionAt: time, sha }, recovery: { ...empty, sha: previous, outcome: "failed" }, servingSha: null },
  ]) {
    f.put(f.receipt, { ...failed, ...change });
    f.reject();
  }
});

test("rejects malformed evidence, conflicting identities and impossible times", () => {
  const f = fixture();
  for (const [name, original, changes] of [
    [f.reservation, f.push, [{ state: "intent" }, { source: "manual" }, { runId: 2 ** 53 }, { attempt: true },
      { sha: previous }, { requestId: requestId.toUpperCase() }, { time: "2026-02-30T12:00:00.987Z" }]],
    [f.claim, { version: 1, requestId, sha }, [{ sha: previous }, { version: true }, { extra: "PRIVATE" }]],
    [f.manager, f.record, [{ exitCode: "killed" }, { exitStatus: false }, { recordedAt: "2026-01-01T11:59:59Z" },
      { invocationId: "d".repeat(32) }, { serviceResult: "exit-code" }]],
    [f.receipt, f.data, [{ exit: 1 }, { servingSha: previous }, { requestedSha: previous }, { resolvedSha: previous },
      { target: "other" }, { unit: "other" }, { finishedAt: "2026-01-01T12:00:11.000Z" },
      ...[{ sha: previous }, { recording: "failed" }, { journey: "error" }, { build: "failed" },
        { decisionAt: "2026-01-01T12:00:00.986Z" }].map(item => ({ candidate: { ...f.data.candidate, ...item } }))]],
  ] as const) {
    for (const change of changes) {
      f.put(name, { ...original, ...change });
      f.reject();
    }
    f.put(name, '{"version":1,' + JSON.stringify(original).slice(1));
    f.reject();
    f.put(name, "PRIVATE");
    f.reject();
    f.put(name, original);
  }
  f.run(null, "", "../" + sha);
  f.put(f.reservation + ".tmp", "legacy");
  f.reject();
});

test("completion cannot predate finish or lie in the future, but delivery can lag capture", () => {
  const f = fixture();
  for (const stamp of ["1767268800986999", "1767268810000001", "invalid"]) {
    f.put("journal", f.line.replace(f.row.__REALTIME_TIMESTAMP, stamp));
    f.reject();
  }
  f.put("journal", f.line.replace(f.row.__REALTIME_TIMESTAMP, "1767268805000000"));
  f.run("verified");
});

test("bounded journal requires a single literal completion with trusted metadata and clean EOF", () => {
  const f = fixture();
  const unrelated = f.line.replace(f.row.MESSAGE, "private");
  for (const text of ["", f.line.trim(), f.line.repeat(2), f.line + f.line.replace("exit=0", "exit=1"),
    f.line.replace(unit, "other"), f.line.replace(invocationId, sha), f.line.replace(requestId, "PRIVATE"),
    f.line.replace(f.row.MESSAGE, "x".repeat(262144)) + f.line, unrelated.repeat(512) + f.line,
    unrelated.replace("\n", "\r").repeat(512) + f.line]) {
    f.put("journal", text);
    f.reject();
  }
  f.put("journal", f.line);
  f.put("reader", 'import sys; print(open("journal").read(), end=""); sys.exit("PRIVATE")');
  f.reject();
});

test("private paths, lock, ownership and inode checks survive replacement", () => {
  const f = fixture();
  f.reject('lock=open("listener/lock"); fcntl.flock(lock, fcntl.LOCK_EX)');
  f.reject("config['recorder'] += 1");
  linkSync(f.path(f.claim), f.path("alias"));
  f.reject();
  rmSync(f.path("alias"));
  chmodSync(f.path(f.receipt), 0o644);
  f.reject();
  chmodSync(f.path(f.receipt), 0o600);
  renameSync(f.path("manager"), f.path("original"));
  symlinkSync("original", f.path("manager"));
  f.reject();
  renameSync(f.path("original"), f.path("actual"));
  f.put("reader", `import os, shutil
shutil.copy("${f.receipt}", "copy")
os.replace("copy", "${f.receipt}")
print(open("journal").read(), end="")`);
  f.reject('config["manager"]=os.path.abspath("actual")');
});

test("resync both recorder inodes, withhold unsynced output and preserve conflicts", () => {
  const f = fixture();
  for (const name of [f.manager, "manager", "output"]) {
    f.run(null, `sync=os.fsync
def fail(fd):
    if os.path.samefile(fd, "${name}"): raise OSError("PRIVATE")
    sync(fd)
os.fsync=fail`);
    expect(readdirSync(f.path("output")).length).toBe(name === "output" ? 1 : 0);
  }
  f.run("verified");
  f.put(f.result, "conflict");
  f.run(null);
  expect(readFileSync(f.path(f.result), "utf8")).toBe("conflict");
});

test("a distinct recorder UID is required on both its directory and file", () => {
  const f = fixture();
  // Model DynamicUser metadata on an unprivileged runner without changing real ownership.
  f.run("verified", `from unittest.mock import Mock
identities = {os.stat(path).st_ino for path in ["manager", "${f.manager}"]}
def recorder_stat(original):
    def read(*args, **kwargs):
        s = original(*args, **kwargs)
        if s.st_ino not in identities: return s
        return Mock(st_ino=s.st_ino, st_dev=s.st_dev, st_uid=uid+1, st_mode=s.st_mode,
                    st_nlink=s.st_nlink, st_ctime_ns=s.st_ctime_ns)
    return read
os.stat, os.fstat = recorder_stat(os.stat), recorder_stat(os.fstat)
config["recorder"]=uid+1`);
});

test("a pass that failed recording and missing smoke remain unresolved", () => {
  for (const candidate of [
    { ...pass, recording: "failed" }, { ...empty, build: "pass", decisionAt: time, journey: "missing" },
  ]) {
    const f = fixture(1, "unverified");
    f.put(f.receipt, { ...f.data, candidate: { ...candidate, sha } });
    f.run("unresolved");
  }
});
