import { expect, test } from "bun:test";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync,
  symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { reconciliation } from "../../../ops/deploy/publisher/bridge.ts";
import { publish } from "../../../ops/deploy/publisher/publisher.ts";
import { decisionRunner } from "../../../ops/deploy/publisher/runner.ts";
import { fixture, sha } from "./deploy-reconcile-fixture.ts";

const python = ["/usr/bin/python3", "-I", "-B"];
const stage = resolve(import.meta.dir, "../../../ops/deploy/stage-evidence.sh");
const library = "/usr/local/lib/omnislash-deploy";
const read = (file: string) => readFileSync(file, "utf8");
const request = Buffer.from(sha + "\n");
const accounts = ["omnislash", "omnislash-recorder", "omnislash-reader", "omnislash-publisher"]
  .map((name, index) => name + ":x:5100" + index + ":5200" + index + "::/:/bin/false\n").join("");
const group = "omnislash-publisher:x:52003:\n";

function staged() {
  const f = fixture();
  const { path, put } = f;
  expect(Bun.spawnSync([stage, path("bundle")]).success).toBe(true);
  const lib = path("bundle" + library);
  const server = lib + "/evidence/supervisor.py", client = lib + "/publisher/client.py";
  const unit = read(path("bundle/etc/systemd/system/omnislash-deploy-reader.service"));
  const argv = unit.match(/^ExecStart=(.+)$/m)![1]!.split(" ");
  const launch = (address: string) => argv.map(arg => arg
    .replace("${NOTIFY_SOCKET}", address)
    .replace(library + "/evidence/supervisor.py", server));
  const operator = lib + "/evidence/operator.py", runner = lib + "/publisher/runner.ts";
  const dir = path("run"), socket = dir + "/decision.sock";
  mkdirSync(dir);
  chmodSync(dir, 0o710);
  put("passwd", accounts);
  put("group", group);
  // Validate distinct synthetic accounts before mapping them to this unprivileged process.
  writeFileSync(client, read(client).replace("/run/omnislash-evidence", dir)
    .replace("/etc/passwd", path("passwd")).replace("/etc/group", path("group"))
    .replace("return uids[READER], uids[PUBLISHER], group", `
    return os.geteuid(), os.geteuid(), os.getegid()`));
  writeFileSync(server, read(server).replace(library, lib)
    .replace("def main():", `def main():
    assert "AMBIENT_CANARY" not in os.environ`));
  writeFileSync(runner, read(runner).replace(library, lib));
  writeFileSync(operator, read(operator).replace("/etc/passwd", path("passwd"))
    .replace("owner, recorder = identities()", `identities()
    os.chdir("${path(".")}")
    owner = recorder = os.geteuid()
    if os.path.exists("fail-sync"):
        sync = os.fsync
        def fail(fd):
            if os.path.samefile(fd, "output"): raise OSError("private")
            sync(fd)
        os.fsync = fail`)
    .replace("/var/lib/omnislash-ci-deploy", path("listener"))
    .replace("/var/lib/omnislash-deploy-decisions", path("output"))
    .replace("/var/lib/omnislash-deploy-evidence", path("manager"))
    .replace('"/var/lib/omnislash"', JSON.stringify(path("state")))
    .replace("datetime.now(timezone.utc)", "datetime.fromtimestamp(1767268810, timezone.utc)")
    .replace('["/usr/bin/journalctl"]', '[sys.executable, "-I", "-c", open("reader").read()]'));
  const options = { cwd: "/", env: {}, timeout: 10_000, killSignal: "SIGKILL" as const };
  function call() {
    const p = Bun.spawnSync([...python, client], { ...options, stdin: request });
    expect(p.stderr.length + p.stdout.length).toBe(0);
    expect(p.exitCode).toBe(1);
  }
  function refuse(target: string | null = path("notify.sock"), full = false) {
    const p = Bun.spawnSync([...python, "-c", `
import select, socket, subprocess, sys
address, *command = sys.argv[1:]
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as receiver:
    receiver.bind(address)
    receiver.setblocking(False)
    queued = 0
    if ${full ? "True" : "False"}:
        # A single sender can exhaust its own buffer before the receiver fills.
        while True:
            with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
                sender.setblocking(False)
                try:
                    sender.sendto(b"busy", address)
                    queued += 1
                except BlockingIOError:
                    assert queued
                    break
    result = subprocess.run(command, capture_output=True, env={}, timeout=2)
    assert result.returncode == 1 and result.stdout == result.stderr == b""
    for _ in range(queued):
        assert receiver.recv(1024) == b"busy"
    assert not select.select([receiver], [], [], 0)[0]
`, path("notify.sock"), ...(target === null ? [...python, server] : launch(target))], options);
    unlinkSync(path("notify.sock"));
    expect(p.stderr.toString()).toBe("");
    expect(p.exitCode).toBe(0);
  }
  const manager = ["-c", `
import os, select, socket, struct, subprocess, sys
address, *command = sys.argv[1:]
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as receiver:
    receiver.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
    receiver.bind(address)
    try:
        with subprocess.Popen(command, env={"AMBIENT_CANARY": "strip-me"},
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
            receiver.settimeout(2)
            try:
                size = struct.calcsize("3i")
                data, ancillary, flags, _ = receiver.recvmsg(1024, socket.CMSG_SPACE(size))
                assert data == b"READY=1" and flags == 0
                [(level, kind, credentials)] = ancillary
                assert (level, kind) == (socket.SOL_SOCKET, socket.SCM_CREDENTIALS)
                assert struct.unpack("3i", credentials) == (child.pid, os.geteuid(), os.getegid())
                os.write(1, data)
            except Exception:
                child.kill()
                raise
            assert child.communicate() == (b"", b"")
            assert not select.select([receiver], [], [], 0)[0]
            sys.exit(child.returncode)
    finally:
        os.unlink(address)
`, path("notify.sock"), ...launch(path("notify.sock"))];
  async function start(cmd = manager) {
    const p = Bun.spawn([...python, ...cmd], { ...options, stdout: "pipe", stderr: "pipe" });
    const stream = p.stdout.getReader();
    expect(Buffer.from((await stream.read()).value ?? []).toString()).toBe(cmd === manager ? "READY=1" : "ready\n");
    expect(lstatSync(socket).mode & 0o777).toBe(0o660);
    return async (code = 1) => {
      expect(await p.exited).toBe(code);
      expect(await new Response(p.stderr).text()).toBe("");
      expect((await stream.read()).done).toBe(true);
    };
  }
  return { ...f, dir, socket, server, client, operator, runner, call, refuse, start };
}

function transport(directory: string) {
  mkdirSync(directory, { mode: 0o700 });
  const owner = { login: "slashsuite", id: 11 };
  const repository = { owner, id: 12, full_name: "slashsuite/omnislash" };
  const permissions = { metadata: "read", statuses: "write" };
  const scope = { total_count: 1, repositories: [repository] };
  const selection = { repository_selection: "selected", permissions, repositories: [repository] };
  const statuses: unknown[] = [];
  const push = { repository: repository.full_name, repositoryId: 12, workflowId: 422445647,
    ref: "refs/heads/main", event: "push", sha, runId: 42, attempt: 2 };
  let calls = 0;
  const op: Parameters<typeof publish>[0] = {
    pins: { appId: 14, installationId: 13, ownerId: 11, repositoryId: 12, botId: 15, directory },
    current: () => push, now: () => Date.UTC(2026, 0, 1), sign: () => "signed",
    inventory: () => ({ ...selection, ...scope, id: 13, account: owner, app_id: 14, suspended_at: null }),
    request({ url, method, body }) {
      calls++;
      const reply = { url, redirected: false, more: false, status: method === "POST" ? 201 : 200 };
      if (url.endsWith("/access_tokens")) return { ...reply, body: {
        ...selection, token: "temporary", expires_at: "2026-01-01T01:00:00Z",
      } };
      if (url.includes("/installation/repositories")) return { ...reply, body: scope };
      if (method === "GET") return { ...reply, body: statuses.slice() };
      statuses.push({ id: 16, url, creator: { type: "Bot", id: 15 }, ...Object(body) });
      return { ...reply, body: statuses.at(-1) };
    },
  };
  return { op, push, statuses, calls: () => calls };
}

test("only synced staged decisions for the current attempt publish once across restarts", async () => {
  const f = staged();
  const h = transport(f.path("publisher"));
  const factory: typeof decisionRunner = (await import(f.runner)).decisionRunner;
  for (const bad of [sha.toUpperCase(), sha + "\n", sha.slice(1)]) expect(() => factory(bad)).toThrow();
  async function run(code: number) {
    const finish = await f.start();
    const result = publish(h.op, reconciliation(factory(sha)));
    await finish(code);
    expect(existsSync(f.socket)).toBe(false);
    return result;
  }
  f.put("fail-sync", "");
  expect(await run(1)).toBe("withheld");
  expect(readdirSync(f.path("output"))).toHaveLength(1);
  unlinkSync(f.path("fail-sync"));
  h.push.attempt++;
  expect(await run(0)).toBe("withheld");
  expect(h.calls()).toBe(0);
  h.push.attempt--;
  expect(await run(0)).toBe("confirmed");
  expect(await run(0)).toBe("confirmed");
  expect(h.statuses).toHaveLength(1);
});

test("local identity and directory policy precede bind", () => {
  const f = staged();
  const policy = read(f.client).replace("    return os.geteuid(), os.geteuid(), os.getegid()", "    return uids[READER], uids[PUBLISHER], group");
  const check = Bun.spawnSync([...python, "-c", policy.split('if __name__')[0] + "\nassert identities() == (51002, 51003, 52003)"]);
  expect(check.success).toBe(true);
  for (const id of ["0", "65534", "61184", "65519", "51000", "51001", "51002", "051003"]) {
    f.put("passwd", accounts.replace("51003", id));
    f.refuse();
  }
  f.put("passwd", accounts + "alias:x:51002:100::/:/bin/false\n");
  f.refuse();
  f.put("passwd", accounts);
  for (const row of ["", group + group, group.replace("52003", "52002"), group.trimEnd() + "other\n"]) {
    f.put("group", row);
    f.refuse();
  }
  f.put("group", group);
  chmodSync(f.dir, 0o730);
  f.refuse();
  chmodSync(f.dir, 0o710);
  renameSync(f.dir, f.dir + ".real");
  symlinkSync(f.dir + ".real", f.dir);
  f.refuse();
  unlinkSync(f.dir);
  renameSync(f.dir + ".real", f.dir);
  writeFileSync(f.socket, "keep");
  f.refuse();
  expect(read(f.socket)).toBe("keep");
});

test("failed notification leaves no endpoint even with a full manager queue", () => {
  const f = staged();
  for (const target of [null, "", "relative", "@abstract", f.path("missing"), "/" + "x".repeat(108)]) {
    f.refuse(target);
    expect(existsSync(f.socket)).toBe(false);
  }
  f.refuse(undefined, true);
  expect(existsSync(f.socket)).toBe(false);
});

test("bind contention and post-listen changes cannot signal readiness", () => {
  const f = staged();
  const source = read(f.server);
  writeFileSync(f.server, source.replace("server.bind(ENDPOINT)",
    'open(ENDPOINT, "w").write("keep"); os.chmod(ENDPOINT, 0o600)\n        server.bind(ENDPOINT)'));
  f.refuse();
  expect(read(f.socket)).toBe("keep");
  unlinkSync(f.socket);
  for (const change of ["os.chmod(ENDPOINT, 0o600)", 'os.unlink(ENDPOINT); open(ENDPOINT, "w").write("keep"); os.chmod(ENDPOINT, 0o600)']) {
    writeFileSync(f.server, source.replace("server.listen(1)", `server.listen(1)\n            ${change}`));
    f.refuse();
    if (change.startsWith("os.unlink")) expect(read(f.socket)).toBe("keep");
    else expect(existsSync(f.socket)).toBe(false);
  }
});

test("each end independently refuses the wrong kernel peer before invoking the reader", async () => {
  for (const side of ["server", "client"] as const) {
    const f = staged();
    writeFileSync(f[side], read(f[side]).replace(", peer)", ", peer + 1)"));
    const finish = await f.start();
    f.call();
    await finish();
    expect(readdirSync(f.path("output"))).toEqual([]);
  }
});

test("a replacement before the first inode snapshot is never claimed", () => {
  for (const create of ['open(ENDPOINT, "w").close()', "other = socket.socket(socket.AF_UNIX); other.bind(ENDPOINT)"]) {
    const f = staged();
    writeFileSync(f.server, read(f.server).replace("server.bind(ENDPOINT)",
      `server.bind(ENDPOINT)\n        os.unlink(ENDPOINT)\n        ${create}`));
    f.refuse();
    expect(existsSync(f.socket)).toBe(true);
    expect(lstatSync(f.socket).mode & 0o777).toBe(0);
  }
});

test("request needs exact bytes and EOF, replacement survives cleanup", async () => {
  const f = staged();
  writeFileSync(f.server, read(f.server).replace("request = receive", "deadline = monotonic() + 0.3\n                    request = receive"));
  for (const request of ['b"x"', 'b"a"*40+b"\\n!"', 'b"a"*40+b"\\n"', 'b""']) {
    const finish = await f.start();
    const p = Bun.spawnSync([...python, "-c", `
import socket
s = socket.socket(socket.AF_UNIX)
s.settimeout(2)
s.connect("${f.socket}")
s.sendall(${request})
if ${request} in (b"x", b"a"*40+b"\\n!"): s.shutdown(socket.SHUT_WR)
assert s.recv(1) == b""`]);
    await finish();
    expect(p.success).toBe(true);
    expect(existsSync(f.socket)).toBe(false);
  }
  expect(readdirSync(f.path("output"))).toEqual([]);
  writeFileSync(f.server, read(f.server).replace("server.accept()", 'server.accept()\n                os.unlink(ENDPOINT)\n                open(ENDPOINT, "w").close()'));
  const finish = await f.start();
  f.call();
  await finish();
  expect(lstatSync(f.socket).isFile()).toBe(true);
});

test("client rejects invalid lengths, truncation, trailing bytes and missing EOF", async () => {
  const f = staged();
  writeFileSync(f.client, read(f.client).replace("header = receive", "deadline = monotonic() + 0.3\n        header = receive"));
  for (const bytes of ["", "00", "0000", "0401", "000261", "00016162", "000161"]) {
    const finish = await f.start(["-c", `
import socket, os
s = socket.socket(socket.AF_UNIX)
s.bind("${f.socket}")
os.chmod("${f.socket}", 0o660)
s.listen()
print("ready", flush=True)
c, _ = s.accept()
assert c.makefile("rb").read() == b"${sha}\\n"
c.sendall(bytes.fromhex("${bytes}"))
if "${bytes}" == "000161":
    import time
    time.sleep(0.6)
os.unlink("${f.socket}")`]);
    f.call();
    await finish(0);
  }
});

test("bounded capture rejects pipe and process failures and reaps the entire session", async () => {
  const f = staged();
  const original = read(f.server);
  const source = original.replace("return capture(proc, request, deadline)", "return capture(proc, request, monotonic() + 0.4)");
  for (const fault of ['os.write(1,b"x"*1024)', 'os.write(2,b"private")', "sys.exit(2)",
    "os.kill(os.getpid(), 9)", "time.sleep(30)", "if not os.fork(): time.sleep(30)", "interrupt"]) {
    writeFileSync(f.server, fault === "interrupt" ? original.replace("proc = subprocess.Popen(",
      "proc = launch(").replace("def decision(", `def launch(*args, **kwargs):
    p = subprocess.Popen(*args, **kwargs)
    signal.raise_signal(signal.SIGTERM)
    return p

def decision(`).replace("signal.signal(signal.SIGALRM, interrupt)",
        "signal.raise_signal(signal.SIGTERM)\n        signal.signal(signal.SIGALRM, interrupt)") : source);
    writeFileSync(f.operator, `import os, sys, time
assert os.getcwd() == "/" and len(sys.argv) == 1 and sys.flags.isolated and sys.flags.dont_write_bytecode
assert sys.stdin.buffer.read() == b"${sha}\\n"
os.write(1, b"x")
${fault === "interrupt" ? "time.sleep(30)" : fault}`);
    writeFileSync(f.server, read(f.server).replace("os.killpg(proc.pid,", `open("${f.path("pid")}", "w").write(str(proc.pid))
            os.killpg(proc.pid,`));
    const finish = await f.start();
    const start = performance.now();
    f.call();
    await finish();
    expect(performance.now() - start).toBeLessThan(3000);
    expect(() => process.kill(-Number(read(f.path("pid"))), 0)).toThrow();
    unlinkSync(f.path("pid"));
    expect(existsSync(f.socket)).toBe(false);
  }
});

for (const fault of ["stdout", "stderr", "exit", "interrupt", "diagnostic"]) {
  test(`staged journal refuses and reaps the whole group on ${fault}`, async () => {
    const f = staged();
    const module = resolve(f.operator, "../reconcile.py");
    if (fault === "interrupt") {
      // Python selectors can absorb InterruptedError until the outer deadline.
      writeFileSync(f.server, read(f.server).replace("deadline = monotonic() + 8",
        `deadline = monotonic() + 1
    open("${f.path("supervisor")}", "w").write(str(os.getpid()))`)
        .replace("cancelled = True", `cancelled = True
        open("${f.path("interrupted")}", "w").close()`));
    } else {
      writeFileSync(module, read(module).replace("start, finish, now)\n            result",
        "start, finish, now, deadline=time.monotonic() + 0.5)\n            result"));
    }
    f.put("reader", `import os, signal, time
group = os.getpgrp()
assert group == os.getppid()
os.write(1, open("journal", "rb").read())
fault = "${fault}"
child = os.fork() if fault in ("stdout", "stderr", "interrupt") else None
if child == 0:
    os.close(2 if fault == "stdout" else 1)
    time.sleep(30)
    os._exit(0)
with open("pids", "w") as file:
    print(group, os.getpid(), child or group, file=file)
if fault == "interrupt":
    os.kill(int(open("supervisor").read()), signal.SIGTERM)
    time.sleep(30)
elif fault == "exit":
    os.close(1)
    os.close(2)
    time.sleep(30)
elif fault == "diagnostic":
    os.close(1)
    os.write(2, b"PRIVATE")`);
    const finish = await f.start();
    const start = performance.now();
    f.call();
    await finish();
    expect(performance.now() - start).toBeLessThan(3000);
    expect(readdirSync(f.path("output"))).toEqual([]);
    expect(existsSync(f.socket)).toBe(false);
    if (fault === "interrupt") expect(existsSync(f.path("interrupted"))).toBe(true);
    const pids = read(f.path("pids")).trim().split(" ").map(Number);
    for (const pid of pids) expect(existsSync("/proc/" + pid)).toBe(false);
    expect(() => process.kill(-pids[0]!, 0)).toThrow();
  });
}
