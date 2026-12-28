import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { migrate } from "../../../ops/deploy/migrate.ts";

test("migration opens the local store with migrations enabled and closes it", async () => {
  let closed = false;
  await migrate(async options => {
    expect(options.migrate).toBe(true);
    return { async close() { closed = true; } };
  });
  expect(closed).toBe(true);
});

const source = resolve(import.meta.dir, "../../../ops/deploy");
const origin = "https://127.0.0.1";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "deployment-"));
  roots.push(root);
  const repo = join(root, "checkout");
  const bin = join(root, "bin");
  mkdirSync(bin);
  const env = {
    HOME: root, PATH: bin + ":/usr/bin:/bin", TMPDIR: root, DESTDIR: root,
    OMNISLASH_DIR: repo, OMNISLASH_DEPLOY_STATE_DIR: root, OMNISLASH_DEPLOY_HOST: "fixture",
    OMNISLASH_DEPLOY_RESOLVE: "127.0.0.1:443:127.0.0.1", OMNISLASH_DEPLOY_ORIGIN: origin,
    OMNISLASH_PG_URL_FILE: join(root, "pg"), LOG: join(root, "calls"),
    REAL_BUN: process.execPath, STORE: resolve(source, "../../apps/cli/src/db/store.ts"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
  };
  function command(...cmd: string[]) {
    const p = Bun.spawnSync(cmd, { cwd: root, env });
    if (p.exitCode) throw Error(p.stderr.toString());
    return p.stdout.toString().trim();
  }
  cpSync(source, join(root, "bundle"), { recursive: true });
  command("bash", "bundle/install.sh");
  rmSync(join(root, "bundle"), { recursive: true });
  command("git", "init", "-b", "main", "remote");
  const git = (...args: string[]) => command("git", "-C", "remote", ...args);
  function commit() {
    git("-c", "user.name=fixture", "-c", "user.email=fixture", "commit", "-am", "revision", "--allow-empty");
    return git("rev-parse", "HEAD");
  }
  writeFileSync(join(root, "remote/.bun-version"), "1.4.5");
  git("add", ".");
  const before = commit();
  command("git", "clone", "remote", repo);
  const sha = commit();
  writeFileSync(env.OMNISLASH_PG_URL_FILE, "postgres://127.0.0.1/test");
  // Keep the runner and both freshness bounds on one clock even if wall time steps back.
  writeFileSync(join(bin, "date"), "#!/bin/bash\necho 2026-01-01T00:00:00.000Z\n", { mode: 0o755 });
  for (const name of ["bun", "ob", "curl", "pg_dump", "sudo", "systemctl", "sleep"]) {
    writeFileSync(join(bin, name), `#!/bin/bash
echo "\${0##*/} $*" >> "$LOG"
echo 'trace cookie' >&2
case "\${0##*/} $*" in
  'bun --version') echo 1.4.5;;
  'pg_dump '*) [[ $MODE != backup ]] || exit 1; echo dump;;
  'bun ops/deploy/migrate.ts')
    [[ $MODE != migration ]] || exit 1
    if [[ $MODE == dotenv ]]; then
      "$REAL_BUN" -e 'const { resolvePgUrl } = await import(process.env.STORE);
        if (resolvePgUrl() !== (await Bun.file(process.env.OMNISLASH_PG_URL_FILE).text()).trim()) process.exit(1)'
    fi;;
  'bun run '*) [[ $MODE != build || $BUILD_COMMIT != "$SHA" ]];;
  'sudo '*) [[ $MODE != restart ]];;
  'ob deploy record '*)
    [[ $MODE != deploy-write ]] || exit 1
    echo "recorded \${12} for fixture";;
  'ob deploy smoke record '*)
    [[ $MODE != recording ]] || exit 1
    jq -ce --arg result "$9" 'select(.result==$result)' "\${11}" >>"$LOG" || exit 1
    echo "recorded smoke $9 for fixture";;
  'bun apps/ob-dashboard/smoke/run.ts '*)
    file=\${10}
    stamp=$(date -u +%FT%T.%3NZ)
    result=pass; rc=0; step=""
    case "$MODE" in
      shell) result=error; rc=1; step="Sign-in disabled";;
      dns) result=error; rc=1; step=$'invalid\\n';;
      fail) result=fail; rc=2; step=testSteering;;
      mismatch) SHA=bad;;
      timeout) rc=124;;
      stale) stamp=2000-01-01T00:00:00.000Z;;
      corrupt) echo invalid > "$file"; exit 0;;
      missing) exit 0;;
      huge) head -c 16385 /dev/zero > "$file"; exit 0;;
    esac
    echo trace
    jq -n --arg at "$stamp" --arg sha "$SHA" --arg step "$step" --arg result "$result" '{
      revision:$sha, origin_host:"127.0.0.1", started_at:$at, finished_at:$at, result:$result,
      states:8, bombadil_exit:0, failed_step:($step | if . == "" then null else . end), violations:[], trace:"cookie",
      steps:("testHome form save intake projects scoping gate testSteering"|split(" ")|map({name:.,reached:true,completed:true}))
    }' >"$file"
    exit "$rc";;
esac
`, { mode: 0o755 });
  }
  function run(mode = "", overrides: Record<string, string> = {}) {
    writeFileSync(env.LOG, "");
    const p = Bun.spawnSync([join(root, "usr/local/lib/omnislash-deploy/omnislash-deploy.sh")], {
      cwd: root, env: { ...env, ...overrides, SHA: sha, MODE: mode },
    });
    const log = p.stdout.toString() + p.stderr.toString();
    const calls = readFileSync(env.LOG, "utf8");
    expect(log + calls).not.toMatch(/trace|cookie/);
    return { code: p.exitCode, log, calls, head: command("git", "-C", repo, "rev-parse", "HEAD") };
  }
  return { root, sha, before, run };
}

test("installed job runs one journey after each success including unchanged manual starts", () => {
  const { root, sha, run } = fixture();
  const unit = readFileSync(join(root, "etc/systemd/system/omnislash-deploy.service"), "utf8");
  for (const line of ["User=omnislash", "Group=omnislash", "Type=oneshot", "SuccessExitStatus=3",
    "Environment=HOME=/home/omnislash", "Environment=OMNISLASH_STORE=postgres",
    "Environment=OMNISLASH_MASTER_KEY_FILE=/etc/omnislash/master.key",
    "ExecStart=/usr/local/lib/omnislash-deploy/omnislash-deploy.sh"]) expect(unit.split("\n")).toContain(line);
  expect(unit).not.toContain("[Install]");
  writeFileSync(join(root, "deploy-request"), sha);
  for (const changed of [true, false]) {
    const { code, log, calls, head } = run();
    expect(code).toBe(0);
    expect(head).toBe(sha);
    expect(calls.includes("bun ops/deploy/migrate.ts")).toBe(changed);
    expect(calls.includes("sudo -n /usr/bin/systemctl restart omnislash-api.service omnislash-ob-web.service")).toBe(changed);
    const runners = calls.split("\n").filter(line => line.startsWith("bun apps/"));
    expect(runners).toHaveLength(1);
    expect(runners[0]).toStartWith(`bun apps/ob-dashboard/smoke/run.ts --test-journey --origin ${origin} --expect-sha ${sha} --time-limit 1m --report ${root}/`);
    expect(calls.indexOf("--result ok")).toBeGreaterThan(0);
    expect(calls.indexOf("--result ok")).toBeLessThan(calls.indexOf(runners[0]!));
    expect(calls).toContain(`ob deploy smoke record --target omnislash --sha ${sha} --result pass --report-file`);
    expect(calls).not.toContain("--step");
    expect(log).toContain("Jasper smoke pass");
  }
});

test("pin refusal, rollback and failed restart never run a journey", () => {
  const { root, before, run } = fixture();
  writeFileSync(join(root, "deploy-request"), before);
  for (const mode of ["pin", "backup", "migration", "build", "restart"]) {
    const r = run(mode);
    expect(r.code).toBe(mode === "pin" ? 3 : 1);
    expect(r.calls).not.toMatch(/smoke/);
    expect(r.calls).toContain("--result " + (["pin", "restart"].includes(mode) ? "refused" : "rolled-back"));
    if (mode !== "restart") expect(r.head).toBe(before);
  }
});

test("a pin from the API request override cannot silently become an unpinned deploy", () => {
  const { root, before, run } = fixture();
  const request = join(root, "custom-request");
  writeFileSync(request, before);
  const r = run("", { OMNISLASH_DEPLOY_REQUEST_FILE: request });
  expect(r.code).toBe(3);
  expect(r.head).toBe(before);
  expect(r.calls).toContain("--result refused");
  expect(r.calls).not.toMatch(/bun install|--test-journey/);
  expect(existsSync(request)).toBe(false);
});

test("an environment URL cannot redirect migration away from the file-backed dump", () => {
  const { before, run } = fixture();
  const r = run("", { OMNISLASH_PG_URL: "postgres://127.0.0.1/other" });
  expect(r.code).toBe(1);
  expect(r.head).toBe(before);
  expect(r.calls).toBe("");
  expect(r.log).toContain("OMNISLASH_PG_URL");
  expect(r.log).not.toContain("/other");
});

test("Bun cannot load a different migration URL from the checkout after the guard", () => {
  const { root, run } = fixture();
  writeFileSync(join(root, "checkout/.env.local"), "OMNISLASH_PG_URL=postgres://127.0.0.1/other\n");
  const r = run("dotenv");
  expect(r.calls).toContain("bun ops/deploy/migrate.ts");
  expect(r.code).toBe(0);
});

test("failed deploy recording never starts smoke", () => {
  const r = fixture().run("deploy-write");
  expect(r.code).toBe(1);
  expect(r.calls).not.toMatch(/--test-journey|deploy smoke record/);
  expect(r.log).toContain("deploy record failed");
});

test("unavailable or inconsistent evidence and failed recording keep deployment successful", () => {
  const { sha, run } = fixture();
  for (const mode of ["shell", "dns", "timeout", "mismatch", "stale", "corrupt", "missing", "huge", "fail", "recording"]) {
    const r = run(mode);
    expect(r.code).toBe(0);
    expect(r.head).toBe(sha);
    expect(r.calls).toContain("--result ok");
    const step = mode === "fail" ? "testSteering" : mode === "shell" ? "Sign-in disabled"
      : ["dns", "recording"].includes(mode) ? null : "evidence";
    if (step) {
      expect(r.calls).toContain(`--at 2026-01-01T00:00:00.000Z --step ${step}\n`);
      expect(r.log).toContain(`Jasper smoke ${mode === "fail" ? "fail" : "error"} (${step})`);
    } else expect(r.calls).not.toContain("--step");
    expect(r.log).not.toContain("Jasper smoke pass");
    expect(r.log).toContain("Jasper smoke " + (mode === "recording" ? "recording failed" : mode === "fail" ? "fail" : "error"));
  }
});
