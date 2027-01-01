import { afterEach, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const deploy = resolve(import.meta.dir, "../../../ops/deploy");
const lib = "usr/local/lib/omnislash-deploy";
const units = "etc/systemd/system";
const unit = "omnislash-deploy.service";
const template = "omnislash-deploy-evidence@.service";
const reader = "omnislash-deploy-reader.service";
const files = new Map([
  [`${units}/${template}`, `evidence/${template}`],
  [`${units}/${reader}`, `evidence/${reader}`],
  [`${units}/${unit}.d/manager.conf`, "evidence/manager.conf"],
  [`${lib}/evidence/bridge.py`, "evidence/bridge.py"],
  [`${lib}/evidence/listener_source.py`, "evidence/listener_source.py"],
  [`${lib}/evidence/manager_source.py`, "evidence/manager_source.py"],
  [`${lib}/evidence/mediated.py`, "evidence/mediated.py"],
  [`${lib}/evidence/operator.py`, "evidence/operator.py"],
  [`${lib}/evidence/reader_input.py`, "evidence/reader_input.py"],
  [`${lib}/evidence/reconcile.py`, "evidence/reconcile.py"],
  [`${lib}/evidence/source_endpoint.py`, "evidence/source_endpoint.py"],
  [`${lib}/evidence/source_services.py`, "evidence/source_services.py"],
  [`${lib}/evidence/supervisor.py`, "evidence/supervisor.py"],
  [`${lib}/manager-exit.py`, "evidence/manager-exit.py"],
  [`${lib}/publisher/bridge.ts`, "publisher/bridge.ts"],
  [`${lib}/publisher/client.py`, "publisher/client.py"],
  [`${lib}/publisher/github.ts`, "publisher/github.ts"],
  [`${lib}/publisher/github_http.py`, "publisher/github_http.py"],
  [`${lib}/publisher/operator.ts`, "publisher/operator.ts"],
  [`${lib}/publisher/publisher.ts`, "publisher/publisher.ts"],
  [`${lib}/publisher/runner.ts`, "publisher/runner.ts"],
  [`${lib}/publisher/signer.ts`, "publisher/signer.ts"],
]);

const reviewedModules = [
  "evidence/mediated.py", "evidence/reader_input.py",
  "evidence/source_endpoint.py", "evidence/source_services.py",
];

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const parent = mkdtempSync(join(tmpdir(), "stage-"));
  roots.push(parent);
  const cwd = join(parent, "unrelated");
  mkdirSync(cwd);
  const source = join(parent, "source");
  cpSync(deploy, source, { recursive: true });
  const dest = join(parent, "new bundle");
  const script = join(source, "stage-evidence.sh");
  const marker = join(parent, "service-called");
  writeFileSync(join(cwd, "systemctl"), '#!/bin/sh\ntouch "$MARKER"\nexit 1\n', { mode: 0o755 });
  function stage(args: string[], mask = "077", limited = false) {
    const result = Bun.spawnSync([
      "bash", "-c", `umask ${mask}; ${limited ? "ulimit -f 1;" : ""} exec "$@"`, "_", script, ...args,
    ], { cwd, env: { PATH: `${cwd}:/usr/bin:/bin`, MARKER: marker, DESTDIR: cwd } });
    expect(existsSync(marker)).toBe(false);
    expect(readdirSync(cwd)).toEqual(["systemctl"]);
    return result.exitCode;
  }
  return { parent, source, dest, stage };
}

function verify(root: string) {
  assert.equal(files.size, 22);
  const dirs = new Set(["."]);
  for (const path of files.keys()) {
    for (let dir = dirname(path); dir !== "."; dir = dirname(dir)) dirs.add(dir);
  }
  const expected = new Set([...dirs, ...files.keys(), "SHA256SUMS"]);
  assert.deepEqual(new Set([".", ...readdirSync(root, { recursive: true })]), expected);
  for (const path of expected) {
    const stat = lstatSync(join(root, path));
    assert(dirs.has(path) ? stat.isDirectory() : stat.isFile());
    assert.equal(stat.mode & 0o7777, dirs.has(path) ? 0o755 : 0o644);
  }
  let manifest = "";
  for (const path of [...files.keys()].sort()) {
    const original = files.get(path);
    assert(original);
    const bytes = readFileSync(join(deploy, original));
    assert.deepEqual(readFileSync(join(root, path)), bytes);
    manifest += createHash("sha256").update(bytes).digest("hex") + "  " + path + "\n";
  }
  assert.equal(readFileSync(join(root, "SHA256SUMS"), "utf8"), manifest);
}

function checkManifest(cwd: string) {
  return Bun.spawnSync(["sha256sum", "-c", "SHA256SUMS"], { cwd }).exitCode;
}

test("independent inventory and reviewed bytes agree across umasks", () => {
  const { stage, dest, parent } = fixture();
  const second = join(parent, "second");
  for (const path of [dest, second]) {
    expect(stage([path], path === dest ? "000" : "077")).toBe(0);
    verify(path);
    expect(checkManifest(path)).toBe(0);
  }
  writeFileSync(join(dest, "extra"), "");
  expect(checkManifest(dest)).toBe(0);
  expect(() => verify(dest)).toThrow();
  writeFileSync(join(second, lib, "manager-exit.py"), "changed");
  expect(checkManifest(second)).toBe(1);
  expect(() => verify(second)).toThrow();
});

for (const relative of reviewedModules) {
  test(`review rejects missing, linked or altered ${relative} even with matching checksums`, () => {
    const { stage, source, dest, parent } = fixture();
    expect(stage([dest])).toBe(0);
    verify(dest);
    const path = `${lib}/${relative}`;
    const staged = join(dest, path);
    const sums = join(dest, "SHA256SUMS");
    const manifest = readFileSync(sums, "utf8");
    unlinkSync(staged);
    writeFileSync(sums, manifest.split("\n").filter((line) => !line.endsWith(`  ${path}`)).join("\n"));
    expect(checkManifest(dest)).toBe(0);
    expect(() => verify(dest)).toThrow();
    symlinkSync(join(deploy, relative), staged);
    writeFileSync(sums, manifest);
    expect(checkManifest(dest)).toBe(0);
    expect(() => verify(dest)).toThrow();

    const altered = join(parent, "altered");
    writeFileSync(join(source, relative), "# changed");
    expect(stage([altered])).toBe(0);
    expect(checkManifest(altered)).toBe(0);
    expect(() => verify(altered)).toThrow();
  });
}

type RefusalPaths = { parent: string; dest: string; shared: string; sentinel: string; link: string };
const refusals: [string, (paths: RefusalPaths) => string[], ("linked" | "existing")?][] = [
  ["no arguments", () => []],
  ["an empty path", () => [""]],
  ["the filesystem root", () => ["/"]],
  ["a relative path", () => ["relative"]],
  ["an extra argument", ({ dest }) => [dest, "extra"]],
  ["a dot component", ({ parent }) => [parent + "/./new bundle"]],
  ["a parent component", ({ shared }) => [shared + "/../new bundle"]],
  ["a shared parent", ({ shared }) => [join(shared, "new")]],
  ["a missing parent", ({ dest }) => [join(dest, "missing")]],
  ["a regular file", ({ sentinel }) => [sentinel]],
  ["a regular file as parent", ({ sentinel }) => [join(sentinel, "new")]],
  ["a link to the parent directory", ({ link }) => [link]],
  ["a linked parent", ({ link }) => [join(link, "new bundle")]],
  ["a destination linked to a file", ({ dest }) => [dest], "linked"],
  ["an existing bundle", ({ dest }) => [dest], "existing"],
];

for (const [name, args, destination] of refusals) {
  test(`staging refuses ${name} and leaves sentinels intact`, () => {
    const { stage, parent, dest } = fixture();
    const sentinel = join(parent, "sentinel");
    writeFileSync(sentinel, "keep");
    const link = join(parent, "link");
    symlinkSync(parent, link);
    const shared = join(parent, "shared");
    mkdirSync(shared);
    chmodSync(shared, 0o755);
    if (destination === "linked") {
      symlinkSync(sentinel, dest);
    } else if (destination === "existing") {
      mkdirSync(dest);
      writeFileSync(join(dest, "SHA256SUMS"), "existing");
    }

    // spawnSync throws on launch failure and returns a null exit code on signal.
    expect(stage(args({ parent, dest, shared, sentinel, link }))).toBe(1);
    if (destination === "linked") {
      expect(lstatSync(dest).isSymbolicLink()).toBe(true);
    } else if (destination === "existing") {
      expect(readdirSync(dest)).toEqual(["SHA256SUMS"]);
      expect(readFileSync(join(dest, "SHA256SUMS"), "utf8")).toBe("existing");
    } else {
      expect(existsSync(dest)).toBe(false);
    }
    expect(readFileSync(sentinel, "utf8")).toBe("keep");
    expect(readdirSync(shared)).toEqual([]);
  });
}

test("missing, nonregular and linked sources fail before staging", () => {
  const { source, dest, stage } = fixture();
  const path = join(source, "publisher/publisher.ts");
  const saved = path + ".saved";
  renameSync(path, saved);
  const reject = () => {
    expect(stage([dest])).not.toBe(0);
    expect(existsSync(dest)).toBe(false);
  };
  reject();
  mkdirSync(path);
  reject();
  rmSync(path, { recursive: true });
  symlinkSync(saved, path);
  reject();
  unlinkSync(path);
  renameSync(saved, path);
  for (const relative of reviewedModules) {
    const module = join(source, relative);
    unlinkSync(module);
    reject();
    mkdirSync(module);
    reject();
    rmSync(module, { recursive: true });
    symlinkSync(join(deploy, relative), module);
    reject();
    unlinkSync(module);
    cpSync(join(deploy, relative), module);
  }
  const service = join(source, "evidence", reader);
  renameSync(service, service + ".saved");
  symlinkSync(service + ".saved", service);
  reject();
  unlinkSync(service);
  renameSync(service + ".saved", service);
  const dir = join(source, "evidence");
  renameSync(dir, dir + ".saved");
  symlinkSync(dir + ".saved", dir);
  reject();
  expect(readFileSync(path)).toEqual(readFileSync(join(deploy, "publisher/publisher.ts")));
});

test("a write limit leaves an incomplete tree without a completion manifest", () => {
  const { stage, dest } = fixture();
  expect(stage([dest], "077", true)).not.toBe(0);
  expect(readFileSync(join(dest, units, template))).toEqual(readFileSync(join(deploy, "evidence", template)));
  expect(existsSync(join(dest, "SHA256SUMS"))).toBe(false);
  expect(() => verify(dest)).toThrow();
});

test("staged mediated reconciliation refuses an expired deadline before peer checks", () => {
  const { stage, dest, parent } = fixture();
  expect(stage([dest])).toBe(0);
  verify(dest);
  const cwd = join(parent, "output");
  mkdirSync(cwd);
  const result = Bun.spawnSync(["python3", "-I", "-B", "-c", `
import socket, sys, time
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, sys.argv[1])
from evidence import reader_input, mediated, listener_source, manager_source, reconcile
for module in (reader_input, mediated, listener_source, manager_source, reconcile):
    filename = module.__name__.split(".")[-1] + ".py"
    assert Path(module.__file__).resolve() == Path(sys.argv[1], "evidence", filename).resolve()
assert reader_input.mediated is mediated
assert callable(reader_input.encode) and callable(reader_input.read)
assert callable(mediated.reconcile)

listener, manager = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
with patch.object(manager_source, "require", wraps=manager_source.require) as check, \
     patch.object(socket.socket, "getsockopt") as peer, patch("subprocess.Popen") as spawn:
    decision = mediated.reconcile("a" * 40, listener=listener, manager=manager,
        reader=101, owner=102, recorder=103, output=str(Path.cwd()),
        now=datetime.now(timezone.utc), journal=["unused"], deadline=time.monotonic() - 1)
    check.assert_called_once_with(False)
    peer.assert_not_called()
    spawn.assert_not_called()
assert decision is None
assert listener.fileno() == manager.fileno() == -1
`, join(dest, lib)], { cwd, env: {} });
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
  expect(readdirSync(cwd)).toEqual([]);
  verify(dest);
});

test("staged modules load in isolation and the unit resolves its collector offline", () => {
  const { stage, dest, parent } = fixture();
  expect(stage([dest])).toBe(0);
  const library = join(dest, lib);
  const cwd = join(parent, "imports");
  mkdirSync(cwd);
  function run(cmd: string[], env = {}) {
    const result = Bun.spawnSync(cmd, { cwd, env });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  }
  run(["python3", "-I", "-B", "-c", `
import runpy, sys
from pathlib import Path

library = Path(sys.argv[1])
sys.path.insert(0, str(library))
from evidence.bridge import reconcile_bytes
from evidence.reconcile import reconcile
from evidence import operator, listener_source, manager_source, source_endpoint, source_services

for module in (source_services, source_endpoint, listener_source, manager_source):
    filename = module.__name__.split(".")[-1] + ".py"
    assert Path(module.__file__).resolve() == library / "evidence" / filename
assert source_services.source_endpoint is source_endpoint
assert source_services.listener_source is listener_source
assert source_services.manager_source is manager_source
assert callable(source_services.serve_listener) and callable(source_services.serve_manager)

runpy.run_path(str(library / "publisher/github_http.py"))
runpy.run_path(str(library / "manager-exit.py"))
`, library]);
  run([process.execPath, "-e", `
    const { reconciliation } = await import(process.env.LIB + "/publisher/bridge.ts");
    const { publish } = await import(process.env.LIB + "/publisher/publisher.ts");
    await import(process.env.LIB + "/publisher/operator.ts");
    if (!reconciliation || !publish) process.exit(1);
  `], { LIB: library });
  expect(readdirSync(cwd)).toEqual([]);
  verify(dest);
  const system = join(dest, units);
  const service = readFileSync(join(system, template), "utf8");
  expect(service.split("\n")).toContain(`ExecStart=/usr/bin/python3 -I /${lib}/manager-exit.py`);
  expect(readFileSync(join(system, reader), "utf8")).toBe(`[Unit]
Description=OmniSlash deployment evidence reader
AssertPathExists=/etc/omnislash-reader/approved

[Service]
Type=notify
NotifyAccess=main
User=omnislash-reader
Group=omnislash-publisher
SupplementaryGroups=systemd-journal
WorkingDirectory=/
ExecStart=/usr/bin/env -i NOTIFY_SOCKET=\${NOTIFY_SOCKET} /usr/bin/python3 -I -B /${lib}/evidence/supervisor.py
Restart=no
KillMode=control-group
TimeoutStartSec=5s
RuntimeMaxSec=10s
TimeoutStopSec=2s
UMask=0077
CapabilityBoundingSet=
AmbientCapabilities=
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateDevices=yes
PrivateNetwork=yes
RestrictAddressFamilies=AF_UNIX
ReadWritePaths=/run/omnislash-evidence /var/lib/omnislash-deploy-decisions
InaccessiblePaths=-/etc/omnislash-publisher -/run/omnislash-publisher -/var/lib/omnislash-publisher-intents
InaccessiblePaths=-/opt/omnislash -/var/lib/omnislash -/var/lib/omnislash-ci-deploy -/var/lib/omnislash-deploy-evidence
ReadOnlyPaths=-/run/log/journal -/var/log/journal
InaccessiblePaths=-/run/systemd/journal
`);
  const original = readFileSync(join(deploy, unit), "utf8");
  writeFileSync(join(system, unit), original.replace(/^ExecStart=.*$/m, "ExecStart=/usr/bin/true"));
  for (const target of ["sysinit", "basic", "network-online"]) {
    writeFileSync(join(system, target + ".target"), "[Unit]\nDefaultDependencies=no\n");
  }
  run(["systemd-analyze", "verify", "--man=no", "--generators=no", join(system, unit), join(system, template), join(system, reader)],
    { SYSTEMD_UNIT_PATH: system });
});
