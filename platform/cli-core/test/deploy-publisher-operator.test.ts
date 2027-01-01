import { expect, test } from "bun:test";
import "../../../ops/deploy/publisher/signer.ts";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync,
  symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { generateKeyPairSync, verify } from "node:crypto";
import { fixture, outcomes, sha } from "./deploy-reconcile-fixture.ts";

const python = ["/usr/bin/python3", "-I", "-B"];
const stage = resolve(import.meta.dir, "../../../ops/deploy/stage-evidence.sh");
const library = "/usr/local/lib/omnislash-deploy";
const read = (file: string) => readFileSync(file, "utf8");

const accounts = ["omnislash", "omnislash-recorder", "omnislash-reader", "omnislash-publisher"]
  .map((name, index) => name + ":x:5100" + index + ":5200" + index + "::/:/bin/false\n").join("");
const group = "omnislash-publisher:x:52003:\n";

function staged(f = fixture()) {
  const { path, put } = f;
  expect(Bun.spawnSync([stage, path("bundle")]).success).toBe(true);
  const lib = path("bundle" + library);
  const server = lib + "/evidence/supervisor.py", client = lib + "/publisher/client.py";
  const operator = lib + "/evidence/operator.py", runner = lib + "/publisher/runner.ts";
  const dir = path("run"), socket = dir + "/decision.sock";
  mkdirSync(dir);
  chmodSync(dir, 0o710);
  put("passwd", accounts);
  put("group", group);
  writeFileSync(client, read(client).replace("/run/omnislash-evidence", dir)
    .replace("/etc/passwd", path("passwd")).replace("/etc/group", path("group"))
    .replace("return uids[READER], uids[PUBLISHER], group", `
    return os.geteuid(), os.geteuid(), os.getegid()`));
  writeFileSync(server, read(server).replace(library, lib));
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
  const manager = ["-c", `
import os, select, socket, subprocess, sys
address, server = sys.argv[1:]
with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as receiver:
    receiver.bind(address)
    try:
        with subprocess.Popen([sys.executable, "-I", "-B", server], env={"NOTIFY_SOCKET": address},
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
            receiver.settimeout(2)
            try:
                os.write(1, receiver.recv(1024))
            except TimeoutError:
                child.kill()
                raise
            assert child.communicate() == (b"", b"")
            assert not select.select([receiver], [], [], 0)[0]
            sys.exit(child.returncode)
    finally:
        os.unlink(address)
`, path("notify.sock"), server];
  async function start() {
    const p = Bun.spawn([...python, ...manager], { ...options, stdout: "pipe", stderr: "pipe" });
    const stream = p.stdout.getReader();
    expect(Buffer.from((await stream.read()).value ?? []).toString()).toBe("READY=1");
    expect(lstatSync(socket).mode & 0o777).toBe(0o660);
    return async (code = 1) => {
      expect(await p.exited).toBe(code);
      expect(await new Response(p.stderr).text()).toBe("");
      expect((await stream.read()).done).toBe(true);
    };
  }
  const pub = lib + "/publisher/";
  const entry = pub + "operator.ts";
  const signer = pub + "signer.ts";
  const helper = pub + "github_http.py";
  const intents = path("intents");
  mkdirSync(intents, { mode: 0o700 });
  const pinsFile = path("pins.json"), proof = path("inventory.json"), key = path("app.pem");
  const clock = path("clock");
  put("clock", now);
  put("calls", "");
  put("returned", "");
  put("pins.json", pins);
  put("inventory.json", envelope);
  writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }));
  for (const file of [pinsFile, proof, key]) chmodSync(file, 0o640);
  const fakeTime = 'Date.now = () => Number(require("node:fs").readFileSync("' + clock + '", "utf8"));\n';
  writeFileSync(entry, fakeTime + read(entry).replace(library, lib)
    .replace("return push;", `require("node:fs").appendFileSync("${path("returned")}", "1"); return push;`)
    .replace("/usr/local/bin/bun", process.execPath)
    .replace("/etc/omnislash-publisher", path("."))
    .replace("/run/omnislash-publisher/inventory.json", proof)
    .replace("/var/lib/omnislash-publisher-intents", intents)
    .replace("s.uid === 0n", "s.uid === BigInt(process.geteuid())")
    .replace("s.uid === 0 ", "s.uid === process.geteuid() ")
    .replace('p === "/"', 'p === "' + path(".") + '"')
    .replace("set(os.getgroups())", "{gid}"));
  writeFileSync(signer, read(signer).replace("/etc/omnislash-publisher/app.pem", key)
    .replace("process.stdout.write(jwt());", `const token = jwt();
      require("node:fs").writeFileSync("${path("signed")}", "");
      process.stdout.write(token);`));
  writeFileSync(pub + "github.ts", read(pub + "github.ts").replace(library, lib));
  const fake = `
import io
from pathlib import Path
root = Path("${path(".")}")
class Socket:
    def sendall(self, data):
        assert (root / "${f.result}").is_file()
        with (root / "calls").open("ab") as out:
            out.write(data)
    def makefile(self, *args):
        i = int((root / "index").read_text())
        (root / "index").write_text(str(i + 1))
        if i == int((root / "trigger").read_text()):
            target = (root / "target").read_text()
            if target == "clock":
                (root / target).write_text(str(${expiresAt}))
            else:
                (root / "replacement").replace(root / target)
        return io.BytesIO((root / str(i)).read_bytes())
    def close(self):
        pass
def connect(self):
    assert self.host == "api.github.com" and self._context.check_hostname and self._context.verify_mode == ssl.CERT_REQUIRED
    self.sock = Socket()
http.client.HTTPSConnection.connect = connect
`;
  const script = read(helper).replace('if __name__ == "__main__":', fake + '\nif __name__ == "__main__":');
  expect(script).toContain(fake);
  writeFileSync(helper, script);
  function command(code: number, args = [sha]) {
    const p = Bun.spawnSync([process.execPath, entry, ...args], options);
    expect(p.stderr.toString()).toBe("");
    expect(p.stdout.toString()).toBe(["confirmed\n", "withheld\n", "uncertain\n"][code]!);
    expect(p.exitCode).toBe(code);
  }
  async function execute(code: number, responses: unknown[] = [], trigger = -1, target = "clock", sync = true) {
    put("index", 0);
    put("trigger", trigger);
    put("target", target);
    put("clock", now);
    if (target !== "clock") {
      put("replacement", read(path(target)));
      chmodSync(path("replacement"), 0o640);
    }
    responses.forEach((body, i) => {
      const text = JSON.stringify(body);
      const status = i === 3 || i === 9 ? 201 : 200;
      put(String(i), "HTTP/1.1 " + status + " Result\r\nContent-Length: " + text.length + "\r\n\r\n" + text);
    });
    const finish = await start();
    command(code);
    await finish(sync ? 0 : 1);
  }
  return { ...f, entry, signer, key, proof, pinsFile, command, execute,
    signed: () => existsSync(path("signed")), calls: () => read(path("calls")),
    intent: () => existsSync(intents + "/" + sha + "-42-2") };
}

const now = Date.UTC(2026, 0, 1), expiresAt = now + 300_000;
const pins = { installationId: 13, repositoryId: 12, ownerId: 11, appId: 14, botId: 15 };
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const owner = { login: "slashsuite", id: 11 };
const repository = { full_name: "slashsuite/omnislash", id: 12, owner };
const run = { repository, head_repository: repository, head_sha: sha, head_branch: "main", event: "push",
  workflow_id: 422445647, path: ".github/workflows/ci.yml", id: 42, run_attempt: 2, run_number: 10 };
const tip = { ref: "refs/heads/main", object: { type: "commit", sha } };
const runs = { total_count: 1, workflow_runs: [run] };
const current = [tip, runs, tip];
const permissions = { metadata: "read", statuses: "write" };
const access = { total_count: 1, repositories: [repository] };
const selection = { permissions, repository_selection: "selected", repositories: [repository] };
const installation = { ...selection, ...access, id: 13, account: owner, app_id: 14, suspended_at: null };
const envelope = { ...pins, sha, attempt: 2, runId: 42, issuedAt: now, expiresAt, installation };
const token = { ...selection, token: "temporary", expires_at: "2026-01-01T01:00:00Z" };
const before = [...current, token, access, []];
const repo = "/repos/slashsuite/omnislash";
const status = repo + "/statuses/" + sha;
const listing = repo + "/commits/" + sha + "/statuses?per_page=100&page=1";

const ref = "GET " + repo + "/git/ref/heads/main";
const reads = [ref, "GET " + repo + "/actions/workflows/422445647/runs?branch=main&event=push&head_sha=" + sha + "&per_page=100", ref];
const lookup = [...reads, "POST /app/installations/13/access_tokens", "GET /installation/repositories?per_page=100", "GET " + listing];
const writeAndRead = [...lookup, ...reads, "POST " + status, "GET " + listing];

function requests(calls: string) {
  return Array.from(calls.matchAll(/(GET|POST) ([^ ]+) HTTP/g), m => m[1] + " " + m[2]);
}

test("staged command signs only after reconciliation, posts once and confirms both terminal outcomes", async () => {
  for (const { f, decision } of [{ f: fixture(), decision: "verified" }, [...outcomes()][1]!]) {
    const h = staged(f);
    const payload = { context: "omnislash/deploy/42/2", state: decision === "verified" ? "success" : "failure", description: decision };
    const row = { ...payload, id: 16, creator: { type: "Bot", id: 15 }, url: "https://api.github.com" + status };
    await h.execute(0, [...before, ...current, row, [row]]);
    const calls = h.calls();
    expect(requests(calls)).toEqual(writeAndRead);
    expect(calls).toContain(JSON.stringify(payload));
    expect(calls).toContain(JSON.stringify({ repository_ids: [12], permissions }));
    const auth = Array.from(calls.matchAll(/Authorization: Bearer (\S+)/g), m => m[1]!);
    expect(auth.slice(1)).toEqual(Array(4).fill("temporary"));
    const [header, body, signature] = auth[0]!.split(".");
    expect(verify("RSA-SHA256", Buffer.from(header + "." + body), publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toEqual({ iss: 14, iat: now / 1000 - 60, exp: now / 1000 + 480 });
    await h.execute(0, [...before.slice(0, 5), [row]]);
    expect(h.calls().split("POST " + status)).toHaveLength(2);
  }
}, 20000);

test("rejects malformed or broader independent evidence before the reader", () => {
  const h = staged();
  writeFileSync(h.entry, read(h.entry).replace("const reconcile = reconciliation", 'require("node:fs").writeFileSync("' +
    h.path("reader-start") + '", ""); const reconcile = reconciliation'));
  for (const args of [[], [sha.toUpperCase()], [sha, "extra"]]) h.command(1, args);
  for (const bad of [
    { issuedAt: now + 1 }, { expiresAt: now }, { expiresAt: expiresAt + 1 }, { appId: 1 }, { sha: "b".repeat(40) },
    { extra: true }, { installation: null }, { installation: { ...installation, suspended_at: "today" } },
    { installation: { ...installation, permissions: { ...permissions, contents: "read" } } },
    { installation: { ...installation, total_count: 2, repositories: [repository, { ...repository, id: 99 }] } },
  ]) {
    h.put("inventory.json", { ...envelope, ...bad });
    h.command(1);
  }
  for (const bad of ["{", " ".repeat(65537), JSON.stringify(envelope).replace('"id":11', '"id":11,"id":11')]) {
    h.put("inventory.json", bad);
    h.command(1);
  }
  h.put("inventory.json", envelope);
  for (const bad of [JSON.stringify(pins).replace("{", '{"appId":14,'), { ...pins, extra: 1 }, { ...pins, botId: 0 }]) {
    h.put("pins.json", bad);
    h.command(1);
  }
  h.put("pins.json", pins);
  h.put("passwd", accounts.replace("51003", "51002"));
  h.command(1);
  h.put("passwd", accounts);
  h.put("group", group.trimEnd() + "other\n");
  h.command(1);
  h.put("group", group);
  chmodSync(h.proof, 0o644);
  h.command(1);
  chmodSync(h.proof, 0o640);
  chmodSync(h.path("intents"), 0o750);
  h.command(1);
  chmodSync(h.path("intents"), 0o700);
  const original = read(h.entry);
  writeFileSync(h.entry, original.replace("s.uid === BigInt(process.geteuid())", "s.uid === -1n"));
  h.command(1);
  writeFileSync(h.entry, original);
  linkSync(h.proof, h.path("alias"));
  h.command(1);
  unlinkSync(h.path("alias"));
  renameSync(h.pinsFile, h.path("real"));
  symlinkSync(h.path("real"), h.pinsFile);
  h.command(1);
  expect(existsSync(h.path("reader-start"))).toBe(false);
  expect(h.calls()).toBe("");
}, 15000);

test("failed directory sync, prior attempt and substituted decision never reach HTTP", async () => {
  for (const failure of ["sync", "attempt", "sha"]) {
    const h = staged();
    if (failure === "sync") h.put("fail-sync", "");
    if (failure === "attempt") h.put("inventory.json", { ...envelope, attempt: 1 });
    if (failure === "sha") {
      const client = resolve(h.entry, "../client.py");
      writeFileSync(client, read(client).replace("os.write(1, result)", 'os.write(1, result.replace(b"a"*40, b"b"*40))'));
    }
    await h.execute(1, current, -1, "clock", failure !== "sync");
    expect(h.calls()).toBe("");
    expect(h.signed()).toBe(false);
  }
});

for (const target of ["clock", "pins.json", "inventory.json"]) {
  const match = { context: "omnislash/deploy/42/2", state: "success", description: "verified",
    id: 16, creator: { type: "Bot", id: 15 }, url: "https://api.github.com" + status };

  test("withhold an existing match spanning a change to " + target, async () => {
    const h = staged();
    await h.execute(1, [...before.slice(0, 5), [match]], 5, target);
    expect(requests(h.calls())).toEqual(lookup);
    expect(h.intent()).toBe(false);
  });

  test("keep intent without replay when final match spans a change to " + target, async () => {
    const h = staged();
    await h.execute(2, [...before, ...current, match, [match]], 10, target);
    expect(requests(h.calls())).toEqual(writeAndRead);
    expect(h.intent()).toBe(true);
    await h.execute(2, before);
    expect(requests(h.calls())).toEqual([...writeAndRead, ...lookup]);
    expect(h.intent()).toBe(true);
  });

  test("discard public reads spanning a change to " + target + " on either side of reservation", async () => {
    const first = staged();
    await first.execute(1, current, 1, target);
    expect(first.calls().match(/GET /g)).toHaveLength(3);
    expect(read(first.path("returned"))).toBe("");
    expect(first.signed()).toBe(false);
    const second = staged();
    await second.execute(2, [...before, ...current], 7, target);
    expect(read(second.path("returned"))).toBe("1");
    expect(second.intent()).toBe(true);
    expect(second.calls().match(/GET /g)).toHaveLength(8);
    await second.execute(2, before);
    expect(second.calls()).not.toContain("POST " + status);
  }, 12000);
}

test("key policy, signer diagnostics and expiry after signing withhold token mint", async () => {
  for (const failure of ["key", "stderr", "expired"]) {
    const h = staged();
    if (failure === "key") chmodSync(h.key, 0o644);
    if (failure === "stderr") writeFileSync(h.signer, read(h.signer) + '\nconsole.error("PRIVATE");');
    if (failure === "expired") writeFileSync(h.signer, read(h.signer) +
      '\nrequire("node:fs").writeFileSync("' + h.path("clock") + '","' + expiresAt + '");');
    await h.execute(1, current);
    expect(h.signed()).toBe(failure !== "key");
    expect(h.calls()).not.toContain("POST");
  }
}, 10000);

test("changed push and lost response leave permanent intents without replay", async () => {
  for (const lost of [false, true]) {
    const h = staged();
    const changed = { ...runs, workflow_runs: [{ ...run, id: 43 }] };
    await h.execute(2, [...before, tip, lost ? runs : changed, tip]);
    expect(h.intent()).toBe(true);
    await h.execute(2, before);
    expect(h.calls().split("POST " + status)).toHaveLength(lost ? 2 : 1);
  }
}, 10000);
