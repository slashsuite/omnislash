import { expect, test } from "bun:test";
import { chmodSync, linkSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { empty, fixture, invocationId, outcomes, pass, previous, requestId, sha, time, unit } from "./deploy-reconcile-fixture.ts";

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
  for (const { f, decision } of outcomes()) {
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

function duringOutputSync(action: string) {
  return `sync = os.fsync
def intercept(fd):
    sync(fd)
    if os.path.samefile(fd, "output"):
        ${action}
os.fsync = intercept`;
}

for (const suffix of [".pending", "-other"]) {
  test(`reservation ${suffix} appearing during journal reading prevents linking`, () => {
    const f = fixture();
    const sibling = f.reservation + suffix;
    f.put("reader", `import os
os.mkdir("${sibling}")
print(open("journal").read(), end="")`);
    f.reject();
    expect(readdirSync(f.path(sibling))).toEqual([]);
  });

  test(`reservation ${suffix} at output sync withholds even an identical decision`, () => {
    const f = fixture();
    const sibling = f.reservation + suffix;
    const inject = duringOutputSync(`os.symlink("missing", "${sibling}")`);
    f.run(null, inject);
    const visible = readFileSync(f.path(f.result));
    rmSync(f.path(sibling));
    const result = f.runner(inject)({ maxBuffer: 1024, timeout: 10_000 });
    expect(result.exitCode).toBe(0);
    expect(result.eof).toBe(true);
    expect(result.stderr.byteLength).toBe(0);
    expect(result.stdout.byteLength).toBe(0);
    rmSync(f.path(sibling));
    f.run("verified");
    expect(readFileSync(f.path(f.result))).toEqual(visible);
  });
}

test("fresh reservation scans hold the listener lock and allow unrelated names", () => {
  const f = fixture();
  f.put(f.reservation + "x.pending", "");
  f.put("listener/" + previous + "-other", "");
  f.run("verified", `scan = os.listdir
def probe(fd):
    assert isinstance(fd, int) and os.path.samefile(fd, "listener")
    # A reused or duplicated description shares the previous scan's cursor.
    assert os.lseek(fd, 0, os.SEEK_CUR) == 0
    with open("listener/lock") as other:
        try:
            fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            with open("scans", "a") as log:
                print("held", file=log)
        else:
            raise AssertionError
    names = scan(fd)
    os.lseek(fd, 1, os.SEEK_SET)
    return names
os.listdir = probe`);
  const scans = readFileSync(f.path("scans"), "utf8").trim().split("\n");
  expect(scans).toEqual(["held", "held", "held"]);
});

test("lock replacement and directory scan errors withhold publication at either boundary", () => {
  const replace = 'os.replace("replacement", "listener/lock")';
  for (const late of [false, true]) {
    const f = fixture();
    f.put("replacement", "");
    if (!late) f.put("reader", `import os
${replace}
print(open("journal").read(), end="")`);
    f.run(null, late ? duringOutputSync(replace) : "");
    expect(readdirSync(f.path("output"))).toHaveLength(late ? 1 : 0);
    expect(readdirSync(f.path("."))).not.toContain("replacement");
  }
  for (const failAt of [1, 2, 3]) {
    const f = fixture();
    f.run(null, `scan = os.listdir
calls = 0
def fail(fd):
    global calls
    calls += 1
    if calls == ${failAt}: raise OSError
    return scan(fd)
os.listdir = fail`);
    expect(readdirSync(f.path("output"))).toHaveLength(failAt === 3 ? 1 : 0);
  }
});

test("journal limits include unrelated rows and the final newline", () => {
  const f = fixture();
  const other = f.line.replace(f.row.MESSAGE, "noise");
  const rows = other.repeat(511) + f.line;
  const exact = rows.replace("noise", "noise" + "x".repeat(262144 - Buffer.byteLength(rows)));
  for (const text of [exact.replace("noise", "noise!"),
    f.line.replace("{", '{"MESSAGE":"noise",'), f.line + other.replace("noise", "deploy-complete?")]) {
    f.put("journal", text);
    f.reject();
  }
  f.put("journal", exact);
  f.run("verified");
});

test("journal diagnostics, signals and nonzero exits silently withhold the decision", () => {
  const f = fixture();
  const valid = 'import os; os.write(1, open("journal", "rb").read())';
  for (const reader of [
    valid + '; os.close(1); os.write(2, b"PRIVATE")',
    'import os; os.write(2, b"PRIVATE"*1000000); ' + valid,
    valid + "; os.kill(os.getpid(), 9)", valid + "; os._exit(1)",
  ]) {
    f.put("reader", reader);
    f.reject();
  }
});

const clock = `
import types
complete = module["completion"]
scope = complete.__globals__
tick = 100
scope["time"] = types.SimpleNamespace(monotonic=lambda: tick)
spawn = scope["subprocess"].Popen
`;

test("invalid and elapsed deadlines refuse before spawning", () => {
  const f = fixture();
  f.reject(clock + `
def forbidden(*args, **kwargs):
    raise AssertionError("unexpected spawn")
scope["subprocess"].Popen = forbidden
def check(*args):
    for value in (99, 100, float("inf"), float("-inf"), float("nan"), True, "101", []):
        try:
            complete(*args, deadline=value)
        except ValueError:
            continue
        raise AssertionError("accepted deadline")
    open("checked", "w").close()
    raise ValueError
scope["completion"] = check
`);
  expect(readFileSync(f.path("checked"), "utf8")).toBe("");
});

test("one deadline covers spawn through the last decoded row", () => {
  for (const [deadline, end, accepted] of [["10**400", 104.9, true], ["10**400", 105, false], [102, 102, false]] as const) {
    const f = fixture();
    const inject = clock + `
def launch(*args, **kwargs):
    global tick
    proc = spawn(*args, **kwargs)
    tick += 1
    return proc
scope["subprocess"].Popen = launch
def parse(line):
    global tick
    row = module["decode"](line)
    tick = ${end}
    open("parsed", "w").close()
    return row
def check(*args):
    scope["decode"] = parse
    complete(*args, deadline=${deadline})
scope["completion"] = check
`;
    if (accepted) f.run("verified", inject);
    else f.reject(inject);
    expect(readFileSync(f.path("parsed"), "utf8")).toBe("");
  }
});

test("a short journal timeout closes both descriptors and reaps the child after EOF", () => {
  const f = fixture();
  f.put("reader", `import os, time
os.write(1, open("journal", "rb").read())
os.close(1)
os.close(2)
open("closed", "w").close()
time.sleep(30)`);
  const start = performance.now();
  f.reject(`
import time
complete = module["completion"]
def check(*args):
    before = set(os.listdir("/proc/self/fd"))
    try:
        complete(*args, deadline=time.monotonic() + 0.4)
    finally:
        assert set(os.listdir("/proc/self/fd")) == before
        try:
            os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            open("reaped", "w").close()
complete.__globals__["completion"] = check
`);
  expect(performance.now() - start).toBeLessThan(2500);
  for (const name of ["closed", "reaped"]) expect(readFileSync(f.path(name), "utf8")).toBe("");
});

// An invalid pin keeps the driver's subsequent reconciliation from touching the fixture.
function prepared(body: string) {
  const f = fixture();
  f.run(null, `
from unittest import TestCase
from unittest.mock import patch
raises = TestCase().assertRaises
result = dict(sha="${sha}", runId=42, attempt=2, decision="verified")
path = "${f.result}"
data = (json.dumps(result, sort_keys=True) + "\\n").encode()
events = []
sync, link = os.fsync, os.link
fault = None

def intercept(fd):
    if os.fstat(fd).st_nlink == 0:
        with open(f"/proc/self/fd/{fd}", "rb") as staged:
            assert staged.read() == data
        event = "anonymous"
    elif os.path.samefile(fd, "output"):
        event = "directory"
    else:
        assert os.path.samefile(fd, path)
        event = "file"
    events.append(event)
    if event == fault:
        raise OSError
    sync(fd)
    if event == "directory" and fault == "replace":
        os.replace("replacement", path)

def publish(src, *args, **kwargs):
    assert os.stat(src).st_nlink == 0
    events.append("link")
    if fault == "link":
        raise OSError
    link(src, *args, **kwargs)

def spent(commit):
    with patch.object(files, "check", side_effect=AssertionError), raises(ValueError):
        commit()

os.fsync, os.link = intercept, publish
before = set(os.listdir("/proc/self/fd"))
with module["Evidence"]() as files:
    output = files.root(config["output"], uid)
    pinned = set(os.listdir("/proc/self/fd"))
${body}
assert set(os.listdir("/proc/self/fd")) == before
`, "invalid");
}

test("anonymous decisions close on abandonment or exception and cannot escape", () => {
  prepared(`
    with files.prepare_output(output, result) as commit:
        assert events == ["anonymous"] and not os.listdir(output)
    spent(commit)
    with raises(RuntimeError):
        with files.prepare_output(output, result) as commit:
            raise RuntimeError
    spent(commit)
    assert events == ["anonymous"] * 2 and not os.listdir(output)
    assert set(os.listdir("/proc/self/fd")) == pinned`);
});

test("concurrent callers can consume only one commit", () => {
  prepared(`
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    start = Barrier(2)
    def attempt():
        start.wait(timeout=2)
        try:
            return commit()
        except ValueError:
            return False
    with files.prepare_output(output, result) as commit, ThreadPoolExecutor(2) as pool:
        calls = [pool.submit(attempt) for _ in range(2)]
        assert sorted(call.result() for call in calls) == [False, True]
    assert events == ["anonymous", "link", "file", "directory"]`);
});

test("commit snapshots the name and bytes, then pins and syncs the named file even on replay", () => {
  prepared(`
    for replay in (False, True):
        events.clear()
        original = result.copy()
        with files.prepare_output(output, original) as commit:
            assert events == ["anonymous"] and os.path.exists(path) == replay
            original.update(runId=7, decision="unresolved")
            assert commit() is True
            spent(commit)
        spent(commit)
        assert events == ["anonymous", "link", "file", "directory"]
        with open(path, "rb") as visible:
            assert visible.read() == data
        if not replay:
            inode = os.stat(path)
        assert os.path.samestat(inode, os.stat(path))
        assert len(os.listdir("/proc/self/fd")) == len(pinned) + 1 + replay`);
});

test("commit checks directory identity before linking and refuses unsafe or conflicting replay", () => {
  prepared(`
    with files.prepare_output(output, result) as commit:
        os.rename("output", "old")
        os.mkdir("output", 0o700)
        with raises(ValueError):
            commit()
        spent(commit)
    assert events == ["anonymous"] and not os.listdir("old") and not os.listdir("output")`);
  for (const setup of ['os.chmod(path, 0o644)', 'link(path, "alias")',
    'os.rename(path, "target"); os.symlink("../target", path)', 'open(path, "ab").write(b"x")']) {
    prepared(`
    with open(path, "wb") as existing:
        existing.write(data)
    os.chmod(path, 0o600)
    ${setup}
    inode = os.lstat(path)
    with files.prepare_output(output, result) as commit:
        with raises((ValueError, OSError)):
            commit()
        spent(commit)
    assert os.path.samestat(inode, os.lstat(path))
    assert events == ["anonymous", "link"]`);
  }
});

for (const fault of ["anonymous", "link", "file", "directory", "replace"]) {
  test(`output failure at ${fault} never succeeds or permits a second attempt`, () => {
    prepared(`
    fault = "${fault}"
    with open("replacement", "wb") as replacement:
        replacement.write(b"changed")
    if fault == "anonymous":
        with raises(OSError):
            with files.prepare_output(output, result):
                raise AssertionError
    else:
        with files.prepare_output(output, result) as commit:
            with raises(ValueError if fault == "replace" else OSError):
                commit()
            spent(commit)
        spent(commit)
    if fault in ("anonymous", "link"):
        assert not os.listdir(output)
    elif fault == "replace":
        assert open(path, "rb").read() == b"changed"
    else:
        assert open(path, "rb").read() == data
        events.clear()
        with files.prepare_output(output, result) as retry:
            with raises(OSError):
                retry()
        assert events == ["anonymous", "link", "file"] + ["directory"] * (fault == "directory")`);
  });
}
