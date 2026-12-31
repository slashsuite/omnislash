import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { reconciliation } from "../../../ops/deploy/publisher/bridge.ts";
import { fixture, sha } from "./deploy-reconcile-fixture.ts";

const stage = resolve(import.meta.dir, "../../../ops/deploy/stage-evidence.sh");
const python = ["/usr/bin/python3", "-I", "-B"];
const line = sha + "\n";
const proof = { attempt: 2, decision: "verified", runId: 42, sha };
const account = (name: string, uid: string) => name + ":x:" + uid + ":100::/:/bin/false\n";
const owner = account("omnislash", "51001");
const recorder = account("omnislash-recorder", "51002");

// Intercept local account reads and capture the production call before mapping to same-user roots.
const harness = `
import builtins, datetime, fcntl, os, runpy, sys
script, fault = sys.argv[1:]
sys.argv = [script]
lib = os.path.dirname(os.path.dirname(script))
original = sys.path.copy()
sys.path.insert(0, lib)
import evidence.bridge as bridge
sys.path.pop(0)
real = bridge.reconcile_bytes
read = builtins.open
def local(path, *args, **kw):
    if path == "/etc/passwd":
        path = "accounts"
    return read(path, *args, **kw)
builtins.open = local
utc = datetime.timezone.utc
start = datetime.datetime.now(utc)
def capture(pin, **kw):
    with read("calls", "a") as calls:
        calls.write(pin + "\\n")
    assert sys.path == [lib] + original
    now = kw.pop("now")
    assert now.tzinfo is utc and start <= now <= datetime.datetime.now(utc)
    assert kw == dict(listener="/var/lib/omnislash-ci-deploy", state="/var/lib/omnislash",
                      manager="/var/lib/private/omnislash-deploy-evidence",
                      output="/var/lib/omnislash-deploy-decisions", journal=["/usr/bin/journalctl"],
                      owner=51001, recorder=51002)
    uid = os.geteuid()
    if fault == "busy":
        lock = read("listener/lock", "rb")
        fcntl.flock(lock, fcntl.LOCK_EX)
    if fault == "sync":
        sync = os.fsync
        def fail(fd):
            if os.path.exists("output/" + pin + "-42-2.json"):
                raise OSError("private detail")
            sync(fd)
        os.fsync = fail
    with read("reader") as command:
        return real(pin, owner=uid, recorder=uid + (fault == "owner"),
                    now=datetime.datetime.fromtimestamp(1767268810, utc),
                    journal=[sys.executable, "-I", "-c", command.read()],
                    **{key: os.path.abspath(key) for key in ("listener","manager","state","output")})
bridge.reconcile_bytes = capture
runpy.run_path(script, run_name="__main__")
`;

function staged() {
  const f = fixture();
  const cwd = f.path(".");
  expect(Bun.spawnSync([stage, f.path("bundle")], { cwd }).exitCode).toBe(0);
  const script = f.path("bundle/usr/local/lib/omnislash-deploy/evidence/operator.py");
  f.put("accounts", owner + recorder);
  mkdirSync(f.path("evidence"));
  for (const name of ["sitecustomize", "evidence/__init__", "operator"]) f.put(name + ".py", 'raise Exception("private detail")');
  const env = { PYTHONPATH: cwd, PYTHONHOME: cwd, PATH: cwd, SHA: "private detail" };
  function run(fault = "", success = false) {
    f.put("calls", "");
    const result = Bun.spawnSync([...python, "-c", harness, script, fault], {
      cwd, env, stdin: Buffer.from(line), timeout: 10_000, maxBuffer: 1024, killSignal: "SIGKILL",
    });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(success ? 0 : 1);
    expect(result.stdout.toString()).toBe(success ? JSON.stringify(proof) + "\n" : "");
    expect(readFileSync(f.path("calls"), "utf8")).toBe(fault === "identity" ? "" : line);
    expect(reconciliation(() => ({
      exitCode: result.exitCode, signal: result.signalCode ?? null, eof: result.success,
      timedOut: result.exitedDueToTimeout !== false, overflow: result.exitedDueToMaxBuffer !== false,
      stdout: result.stdout, stderr: result.stderr,
    }))()).toEqual(success ? proof : null);
  }
  return { ...f, script, cwd, env, runReader: run };
}

test("isolated script rejects arguments and malformed frames silently", () => {
  const { script, cwd, env } = staged();
  for (const input of ["", sha, sha.toUpperCase() + "\n", sha + "\r\n", sha.slice(1) + "\n",
    "é" + sha.slice(2) + "\n", line + "\0", line + line, line + "x".repeat(4096), line]) {
    const args = input === line ? ["/tmp/ignored"] : [];
    const p = Bun.spawnSync([...python, script, ...args], { cwd, env, stdin: Buffer.from(input) });
    expect(p.exitCode).toBe(1);
    expect(p.stdout.length + p.stderr.length).toBe(0);
  }
});

test("local identities must be unambiguous and the static recorder dedicated", () => {
  const f = staged();
  const valid = owner + recorder;
  for (const rows of [owner, recorder, valid + owner, valid + recorder, valid + "bad\n",
    valid + account("alias", "51002"), valid + account("other", "051002"), valid.slice(0, -1),
    ...["", "0", "65534", "61184", "62000", "65519", "51001", String(process.getuid!()),
      "051002", "+51002", "51002 ", "4294967295"].map(id => owner + account("omnislash-recorder", id))]) {
    f.put("accounts", rows);
    f.runReader("identity");
  }
  unlinkSync(f.path("accounts"));
  f.runReader("identity");
});

test("only a fresh synced return crosses the bridge, including on repeat", () => {
  const f = staged();
  f.runReader("busy");
  f.runReader("owner");
  expect(existsSync(f.path(f.result))).toBe(false);
  f.runReader("sync");
  expect(JSON.parse(readFileSync(f.path(f.result), "utf8"))).toEqual(proof);
  f.runReader("", true);
  f.runReader("", true);
  f.put("journal", "");
  f.runReader();
  expect(existsSync(f.path(f.result))).toBe(true);
});

test("linked evidence is refused", () => {
  const f = staged();
  f.put("copy", f.record);
  unlinkSync(f.path(f.manager));
  symlinkSync(f.path("copy"), f.path(f.manager));
  f.runReader();
  expect(existsSync(f.path(f.result))).toBe(false);
});
