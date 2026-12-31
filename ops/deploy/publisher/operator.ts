import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { reconciliation } from "./bridge.ts";
import { github } from "./github.ts";
import { publish } from "./publisher.ts";
import { decisionRunner } from "./runner.ts";

const directory = "/var/lib/omnislash-publisher-intents";
const config = "/etc/omnislash-publisher";
const inventory = "/run/omnislash-publisher/inventory.json";
const library = "/usr/local/lib/omnislash-deploy/publisher";
const limit = 65536;

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid publisher input");
}

function isolated(cmd: string[]) {
  const start = performance.now();
  const r = Bun.spawnSync(cmd, {
    cwd: "/", env: {}, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    timeout: 3000, maxBuffer: 4097, killSignal: "SIGKILL",
  });
  check(performance.now() - start < 3000 && r.success === true && r.exitCode === 0 &&
    r.signalCode === undefined && r.exitedDueToTimeout === false && r.exitedDueToMaxBuffer === false &&
    Buffer.isBuffer(r.stderr) && !r.stderr.length && Buffer.isBuffer(r.stdout) && r.stdout.length <= 4096);
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(r.stdout);
}

function identity() {
  check(process.platform === "linux" && process.cwd() === "/" && !Object.keys(process.env).length);
  // Share the channel's static account, UID alias and exclusive group policy.
  check(isolated(["/usr/bin/python3", "-I", "-B", "-c", `
import os, runpy
_, uid, gid = runpy.run_path("${library}/client.py")["identities"]()
if not (uid == os.getuid() == os.geteuid() and gid == os.getgid() == os.getegid()
        and set(os.getgroups()) <= {gid}):
    raise ValueError
print("ok")
`]) === "ok\n");
}

function parents(path: string) {
  for (let p = dirname(path); ; p = dirname(p)) {
    const s = lstatSync(p);
    check(s.isDirectory() && s.uid === 0 && !(s.mode & 0o022));
    if (p === "/") return;
  }
}

export function input(path: string) {
  parents(path);
  const before = lstatSync(path, { bigint: true });
  check(before.isFile());
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY);
  try {
    const s = fstatSync(fd, { bigint: true });
    check(s.isFile() && s.uid === 0n && s.gid === BigInt(process.getegid!()) && s.nlink === 1n &&
      (s.mode & 0o7777n) === 0o640n && s.size > 0n && s.size <= BigInt(limit));
    const stamp = ({ dev, ino, ctimeNs, size }: typeof s) => [dev, ino, ctimeNs, size].join("/");
    check(stamp(before) === stamp(s));
    const data = Buffer.alloc(Number(s.size) + 1);
    let n = 0;
    while (n < data.length) {
      const count = readSync(fd, data, n, data.length - n, null);
      if (!count) break;
      n += count;
    }
    check(n === Number(s.size) && stamp(fstatSync(fd, { bigint: true })) === stamp(s) &&
      stamp(lstatSync(path, { bigint: true })) === stamp(s));
    return { stamp: stamp(s), data: data.subarray(0, n) };
  } finally {
    closeSync(fd);
  }
}

function decode(file: ReturnType<typeof input>) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.data);
  const value = JSON.parse(text);
  // Require lossless compact JSON, including numeric spelling and unique keys.
  check(JSON.stringify(value) === text.replace(/\n$/, ""));
  return value;
}

function positive(n: unknown) {
  return Number.isSafeInteger(n) && Number(n) > 0;
}

export function configuration() {
  identity();
  const file = input(config + "/pins.json");
  const raw = decode(file);
  const { appId, installationId, ownerId, repositoryId, botId } = raw;
  const pins = { appId, installationId, ownerId, repositoryId, botId };
  check(isDeepStrictEqual(raw, pins) && Object.values(pins).every(positive));
  return { pins, file };
}

function run() {
  const sha = process.argv[2];
  check(process.argv.length === 3 && sha && /^[a-f0-9]{40}$/.test(sha));
  const { pins, file } = configuration();
  const proof = input(inventory);
  const envelope = decode(proof);
  const { runId, attempt, issuedAt, expiresAt } = envelope;
  const account = { id: pins.ownerId, login: "slashsuite" };
  const installation = {
    id: pins.installationId, app_id: pins.appId, account, suspended_at: null,
    repository_selection: "selected", permissions: { metadata: "read", statuses: "write" },
    total_count: 1, repositories: [{ id: pins.repositoryId, full_name: "slashsuite/omnislash", owner: account }],
  };
  check(isDeepStrictEqual(envelope, { ...pins, sha, runId, attempt, issuedAt, expiresAt, installation }) &&
    [runId, attempt, issuedAt, expiresAt].every(positive) && expiresAt - issuedAt <= 300_000);

  function validate() {
    parents(directory);
    const dir = lstatSync(directory);
    check(dir.isDirectory() && dir.uid === process.geteuid!() && (dir.mode & 0o7777) === 0o700);
    check(isDeepStrictEqual(input(config + "/pins.json"), file) && isDeepStrictEqual(input(inventory), proof));
    const now = Date.now();
    check(issuedAt <= now && now < expiresAt);
  }
  validate();
  const transport = github(pins);
  const reconcile = reconciliation(decisionRunner(sha));
  return publish({
    pins: { ...pins, directory }, now: Date.now, inventory: () => envelope.installation,
    current() {
      validate();
      const push = transport.current();
      validate();
      return push;
    },
    sign(id, start, end) {
      validate();
      const jwt = isolated(["/usr/local/bin/bun", library + "/signer.ts", String(id), String(start), String(end)]);
      check(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt));
      return jwt;
    },
    request(request) {
      validate();
      return transport.request(request);
    },
  }, () => {
    const decision = reconcile();
    check(decision && decision.sha === sha && decision.runId === runId && decision.attempt === attempt);
    return decision;
  });
}

if (import.meta.main) {
  let result: ReturnType<typeof publish> = "withheld";
  try { result = run(); } catch { /* Never expose evidence or subprocess errors. */ }
  console.log(result);
  process.exitCode = { confirmed: 0, withheld: 1, uncertain: 2 }[result];
}
