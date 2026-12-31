import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "manager-"));
  roots.push(root);
  cpSync(resolve(import.meta.dir, "../../../ops/deploy"), root, { recursive: true });
  return root;
}

function checkDirectives(unit: string, lines: string[]) {
  for (const line of lines) {
    const key = line.split("=")[0];
    const settings = unit.split("\n").filter(value => value.split("=")[0]?.trim() === key);
    expect(settings).toEqual([line]);
  }
}

test("offline units preserve deployment handlers and isolate the inactive collector", () => {
  const root = fixture();
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const unit = "omnislash-deploy.service";
  const template = "omnislash-deploy-evidence@.service";
  const deploy = read(unit);
  checkDirectives(deploy, [
    "OnSuccess=omnislash-job-recovered@%n.service",
    "OnFailure=omnislash-job-failed@%n.service",
    "SuccessExitStatus=3",
  ]);
  const dest = mkdtempSync(join(tmpdir(), "installed-"));
  roots.push(dest);
  const install = Bun.spawnSync(["bash", "install.sh"], {
    cwd: root, env: { DESTDIR: dest, PATH: "/usr/bin:/bin" },
  });
  expect(install.exitCode).toBe(0);
  const files = new Bun.Glob("**/*").scanSync({ cwd: dest, dot: true, onlyFiles: true });
  expect([...files].sort()).toEqual([
    "etc/systemd/system/omnislash-deploy.service",
    "usr/local/lib/omnislash-deploy/omnislash-deploy.sh",
  ]);
  expect(read("evidence/manager.conf").trim().split("\n")).toEqual([
    "[Unit]", "OnSuccess=omnislash-deploy-evidence@%n.service",
    "OnFailure=omnislash-deploy-evidence@%n.service",
  ]);
  const service = read("evidence/" + template);
  checkDirectives(service, [
    "Type=oneshot", "User=omnislash-recorder", "Group=omnislash-recorder",
    "RemoveIPC=yes", "PrivateTmp=yes", "PrivateDevices=yes", "CapabilityBoundingSet=",
    "IPAddressDeny=any", "ProtectKernelTunables=yes", "ProtectKernelModules=yes",
    "ProtectControlGroups=yes", "RestrictSUIDSGID=yes", "LockPersonality=yes",
    "StateDirectory=omnislash-deploy-evidence",
    "StateDirectoryMode=0700", "UMask=0077", "PrivateNetwork=yes", "ProtectSystem=strict",
    "ProtectHome=yes", "SystemCallFilter=~@network-io", "NoNewPrivileges=yes",
    "InaccessiblePaths=-/opt/omnislash -/etc/omnislash -/run/credentials",
    "ExecStart=/usr/bin/python3 -I /usr/local/lib/omnislash-deploy/manager-exit.py",
  ]);
  expect(service).not.toMatch(/DynamicUser|Environment|Credential|\[Install\]/);
  mkdirSync(join(root, unit + ".d"));
  cpSync(join(root, "evidence/manager.conf"), join(root, unit + ".d/manager.conf"));
  cpSync(join(root, "evidence", template), join(root, template));
  writeFileSync(join(root, unit), deploy.replace(/^ExecStart=.*$/m, "ExecStart=/usr/bin/true"));
  // Keep host units and their diagnostics out of the offline dependency graph.
  for (const target of ["sysinit", "basic", "network-online"]) {
    writeFileSync(join(root, target + ".target"), "[Unit]\nDefaultDependencies=no\n");
  }
  const result = Bun.spawnSync([
    "systemd-analyze", "verify", "--man=no", "--generators=no", join(root, unit), join(root, template),
  ], {
    cwd: root, env: { SYSTEMD_UNIT_PATH: root },
  });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});

function stagedCollector() {
  const root = fixture();
  const stage = join(root, "stage");
  const result = Bun.spawnSync(["bash", "stage-evidence.sh", stage], { cwd: root });
  expect(result.exitCode).toBe(0);
  const lib = join(stage, "usr/local/lib/omnislash-deploy");
  const script = join(lib, "manager-exit.py");
  const source = readFileSync(script, "utf8");
  const state = "/var/lib/omnislash-deploy-evidence";
  expect(source).toContain(`STATE = "${state}"`);
  expect(readFileSync(join(lib, "evidence/operator.py"), "utf8")).toContain(`manager="${state}"`);
  // Relocate both the direct path and any former private fallback together.
  writeFileSync(script, source.replaceAll("/var/lib/", root + "/"));
  return { root, script };
}

test("staged entry refuses the former private redirect without writing through it", () => {
  const { root, script } = stagedCollector();
  const state = join(root, "omnislash-deploy-evidence");
  const target = join(root, "private", "omnislash-deploy-evidence");
  mkdirSync(target, { recursive: true, mode: 0o700 });
  symlinkSync(target, state);
  const run = () => Bun.spawnSync(["/usr/bin/python3", "-I", script], {
    cwd: root, env: {
      MONITOR_UNIT: "omnislash-deploy.service", MONITOR_INVOCATION_ID: "a".repeat(32),
      MONITOR_SERVICE_RESULT: "success", MONITOR_EXIT_CODE: "exited", MONITOR_EXIT_STATUS: "0",
    },
  });
  expect(run().exitCode).toBe(1);
  expect(readdirSync(target)).toEqual([]);
  unlinkSync(state);
  mkdirSync(state, { mode: 0o700 });
  expect(run().exitCode).toBe(0);
  expect(readdirSync(state)).toEqual(["a".repeat(32) + ".json"]);
});

const setup = String.raw`
import contextlib, io, json, os, runpy, stat, sys
from pathlib import Path
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
m = runpy.run_path(sys.argv.pop())
state = Path("omnislash-deploy-evidence")
state.mkdir(mode=0o700)
main = m["main"]
secret = "synthetic-private-value"
env = dict(MONITOR_UNIT="omnislash-deploy.service", MONITOR_INVOCATION_ID="a"*32,
           MONITOR_SERVICE_RESULT="success", MONITOR_EXIT_CODE="exited",
           MONITOR_EXIT_STATUS="0", INVOCATION_ID="b"*32, SECRET=secret)
def run(values, expected):
    log = io.StringIO()
    with patch.dict(os.environ, values, clear=True), contextlib.redirect_stderr(log):
        assert main() == expected
    assert log.getvalue() == ("Cannot record deployment manager exit\n" if expected else "")
path = state / ("a"*32 + ".json")
`;

function python(body: string) {
  const { root, script } = stagedCollector();
  const result = Bun.spawnSync(["/usr/bin/python3", "-I", "-c", setup + body, script], {
    cwd: root, env: {},
  });
  expect(result.stdout.toString()).toBe("");
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
}

test("only exact monitored exits are recorded, with no inference across missed notifications", () => {
  python(String.raw`
from datetime import datetime
for key in env:
    if key.startswith("MONITOR_"):
        run({k:v for k,v in env.items() if k != key}, 1)
for key, values in dict(UNIT=["other.service"], INVOCATION_ID=["0"*32,"A"*32,"a"*31,secret],
                        EXIT_CODE=["killed","dumped"], SERVICE_RESULT=["timeout","signal","exit-code"],
                        EXIT_STATUS=["1","03","-1","9",secret]).items():
    for value in values:
        run(dict(env, **{"MONITOR_"+key:value}), 1)
for status in ("0","3"):
    run(dict(env, MONITOR_SERVICE_RESULT="exit-code", MONITOR_EXIT_STATUS=status), 1)
with patch.object(sys, "argv", ["collector", secret]):
    run(env, 1)
assert not list(state.iterdir())
for letter, status, result in [("a",0,"success"),("c",3,"success"),("d",1,"exit-code")]:
    run(dict(env, MONITOR_INVOCATION_ID=letter*32, MONITOR_EXIT_STATUS=str(status),
             MONITOR_SERVICE_RESULT=result), 0)
    file = state / (letter*32 + ".json")
    assert file.stat().st_uid == state.stat().st_uid == os.geteuid()
    assert state.stat().st_mode == stat.S_IFDIR | 0o700
    assert file.stat().st_mode == stat.S_IFREG | 0o600
    record = json.loads(file.read_bytes())
    datetime.strptime(record.pop("recordedAt"), "%Y-%m-%dT%H:%M:%SZ")
    assert record == dict(version=1, unit=env["MONITOR_UNIT"], invocationId=letter*32,
                          serviceResult=result, exitCode="exited", exitStatus=status)
assert len(list(state.iterdir())) == 3
`);
});

test("private ownership, link refusal, concurrent replay and conflicting exits", () => {
  python(String.raw`
state.chmod(0o750)
run(env, 1)
state.chmod(0o700)
with patch.object(os, "geteuid", return_value=os.geteuid()+1):
    run(env, 1)
state.rename("real")
state.symlink_to("real")
run(env, 1)
state.unlink()
Path("real").rename(state)
def attempt(values):
    try:
        m["capture"](values, state)
        return True
    except ValueError:
        return False
other = dict(env, MONITOR_EXIT_STATUS="3")
with ThreadPoolExecutor(8) as pool:
    results = list(pool.map(attempt, [env, other]*12))
original = path.read_bytes()
assert results == ([True,False]*12 if json.loads(original)["exitStatus"] == 0 else [False,True]*12)
winner = env if results[0] else other
original = original.replace(json.loads(original)["recordedAt"].encode(), b"2000-01-01T00:00:00Z")
path.write_bytes(original)
run(winner, 0)
assert path.read_bytes() == original
path.write_bytes(original.replace(b"2000-01-01T00:00:00Z", b"2000-1-1T0:0:0Z"))
run(winner, 1)
path.write_bytes(original)
path.chmod(0o644)
run(winner, 1)
path.chmod(0o600)
uid = os.geteuid()
with patch.object(os, "geteuid", side_effect=[uid,uid+1]):
    run(winner, 1)
os.link(path, "alias")
run(winner, 1)
path.unlink()
path.symlink_to("../alias")
run(winner, 1)
assert Path("alias").read_bytes() == original and path.is_symlink()
`);
});

test("file and directory sync interruptions require durable replay of identical facts", () => {
  python(String.raw`
sync = os.fsync
calls = []
def interrupt(fd):
    directory = stat.S_ISDIR(os.fstat(fd).st_mode)
    calls.append(directory)
    if len(calls) == fail:
        raise OSError(secret)
    sync(fd)
with patch.object(os, "fsync", interrupt):
    fail = 1
    run(env, 1)
    assert not list(state.iterdir())
    calls.clear()
    fail = 2
    run(env, 1)
    original = path.read_bytes()
    assert calls == [False, True]
    run(dict(env, MONITOR_EXIT_STATUS="3"), 1)
    for fail in [2,3,0]:
        calls.clear()
        run(env, int(bool(fail)))
        assert path.read_bytes() == original
    assert calls == [False, False, True]
assert list(state.iterdir()) == [path]
`);
});
