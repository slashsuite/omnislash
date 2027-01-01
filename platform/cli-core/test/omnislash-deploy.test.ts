import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, statSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { kickLiveDeploy } from "../../../apps/cli/src/api/deploy-kick.ts";
import type { Store } from "../../../apps/cli/src/db/store.ts";
import { migrate } from "../../../ops/deploy/migrate.ts";

import { observeDeployment, type DeploymentCase } from "./deploy-observation.ts";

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
const observations = new Map<string, NonNullable<ReturnType<typeof observeDeployment>>>();
afterEach(() => {
  for (const root of roots.splice(0)) {
    const observation = observations.get(root);
    observations.delete(root);
    observation?.cleanup();
    rmSync(root, { recursive: true, force: true });
    observation?.removed();
  }
});

function fixture(change?: string, selected?: DeploymentCase) {
  const observation = observeDeployment(selected);
  const root = mkdtempSync(join(tmpdir(), "deployment-"));
  roots.push(root);
  if (observation) observations.set(root, observation);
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
    const spawn = () => Bun.spawnSync(cmd, { cwd: root, env });
    const p = observation ? observation.spawn(false, spawn) : spawn();
    if (p.exitCode) throw Error(p.stderr.toString());
    return p.stdout.toString().trim();
  }
  observation?.copy();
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
  const paths = ["apps/cli/src/db/pg/migrations/schema", "apps/cli/src/db/store.ts", "ops/deploy/migrate.ts", "bun.lock"];
  for (const path of paths) {
    mkdirSync(join(root, "remote", path, ".."), { recursive: true });
    writeFileSync(join(root, "remote", path), "initial");
  }
  git("add", ".");
  const before = commit();
  command("git", "clone", "remote", repo);
  if (change) writeFileSync(join(root, "remote", change), change === ".bun-version" ? "1.4.4" : "changed");
  const sha = commit();
  writeFileSync(join(root, "deploy-served-sha"), before);
  writeFileSync(env.OMNISLASH_PG_URL_FILE, "postgres://127.0.0.1/test");
  // Keep the runner and both freshness bounds on one clock even if wall time steps back.
  writeFileSync(join(bin, "date"), "#!/bin/bash\necho 2026-01-01T00:00:00.000Z\n", { mode: 0o755 });
  for (const name of ["bun", "ob", "curl", "pg_dump", "sudo", "systemctl", "sleep", "mv", "git"]) {
    writeFileSync(join(bin, name), `#!/bin/bash
echo "\${0##*/} $*" >> "$LOG"
echo 'trace cookie' >&2
case "\${0##*/} $*" in
  'git '*)
    [[ $MODE != restore || $1 != reset ]] || exit 1
    if [[ $MODE == revision && $1 == rev-parse && $2 == origin/main ]]; then echo origin/main; exit 128; fi
    exec /usr/bin/git "$@";;
  'mv '*)
    [[ $MODE != marker || $(cat "$2") != "$BEFORE" ]] || exit 1
    exec /usr/bin/mv "$@";;
  'bun --version')
    if [[ $MODE == runtime && -e $HOME/started ]]; then echo 1.4.6; else echo 1.4.5; fi;;
  'bun install '*)
    [[ $MODE != dependencies || ! -e $HOME/started ]];;
  'bun -e '*)
    [[ $MODE != wrong-build ]] || exit 1
    [[ $MODE != prior-build || -e $HOME/started || \${!#} != "$BEFORE" ]] || exit 1
    if [[ $MODE == served && -e $HOME/started && \${!#} == "$BEFORE" ]]; then exit 1; fi;;
  'ob deploy status --json')
    at=2025-12-31T23:59:59.000Z; smoke=$at; current=$BEFORE; status=ok
    case "$MODE" in
      absent) echo '[]'; exit;;
      old) smoke=2025-12-30T00:00:00.000Z;;
      newline) smoke="$at"'\\n';;
      impossible) smoke=2025-12-99T00:00:00.000Z;;
      different) current=$SHA;;
      rolled) status=rolled-back;;
    esac
    if [[ -e $HOME/started ]]; then
      current=$SHA; status=ok; at=$(date)
      if [[ $MODE == superseded ]]; then status=refused; fi
    fi
    echo '[{"target":"omnislash","host":"fixture","unit":"omnislash-api.service","sha":"'"$current"'","at":"'"$at"'","result":"'"$status"'","smoke":{"at":"'"$smoke"'","result":"pass","verified":true,"failed_step":null}}]';;
  'pg_dump '*) [[ $MODE != backup ]] || exit 1; echo dump;;
  'bun ops/deploy/migrate.ts')
    [[ $MODE != migration ]] || exit 1
    if [[ $MODE == dotenv ]]; then
      "$REAL_BUN" -e 'const { resolvePgUrl } = await import(process.env.STORE);
        if (resolvePgUrl() !== (await Bun.file(process.env.OMNISLASH_PG_URL_FILE).text()).trim()) process.exit(1)'
    fi;;
  'bun run '*) echo "build $BUILD_COMMIT" >>"$LOG"
    [[ $MODE != rebuild || $BUILD_COMMIT != "$BEFORE" ]] || exit 1
    [[ $MODE != build || $BUILD_COMMIT != "$SHA" ]];;
  'sudo '*) [[ $MODE != second-restart || ! -e $HOME/started ]] || exit 1
    [[ $MODE != restart ]];;
  'ob deploy record '*)
    [[ $MODE != second-record || ! -e $HOME/started ]] || exit 1
    [[ $MODE != deploy-write ]] || exit 1
    echo "recorded \${12} for fixture";;
  'ob deploy smoke record '*)
    [[ $MODE != fail-write || $9 != fail ]] || exit 1
    [[ $MODE != recovery-write || $9 != pass ]] || exit 1
    [[ $MODE != recording ]] || exit 1
    jq -ce --arg result "$9" 'select(.result==$result)' "\${11}" >>"$LOG" || exit 1
    echo "recorded smoke $9 for fixture";;
  'bun apps/ob-dashboard/smoke/run.ts '*)
    file=\${10}
    SHA=$6
    flock -n "$HOME/deploy.lock" true && echo unlocked >>"$LOG"
    touch "$HOME/started"
    if [[ $SHA == "$BEFORE" ]]; then
      if [[ $MODE == twice ]]; then MODE=fail; else MODE=; fi
    fi
    stamp=$(date -u +%FT%T.%3NZ)
    result=pass; rc=0; step=""
    case "$MODE" in
      shell) result=error; rc=1; step="Sign-in disabled";;
      dns) result=error; rc=1; step=$'invalid\\n';;
      former) result=fail; rc=2; step=testSteering;;
      violation) result=fail; rc=2; step=noConsoleErrors;;
      incomplete) result=fail; rc=2; step=gate;;
      request) echo "$SHA" >"$HOME/deploy-request";;
      drift) echo "$BEFORE" >"$HOME/deploy-served-sha";;
      dirty) echo changed >>bun.lock;;
      branch) /usr/bin/git switch -c other;;
      late) stamp=2026-01-01T00:00:01.000Z;;
      bad-exit) result=fail; step=property;;
      mismatch) SHA=bad;;
      timeout) rc=124;;
      stale) stamp=2000-01-01T00:00:00.000Z;;
      corrupt) echo invalid > "$file"; exit 0;;
      missing) exit 0;;
      huge) head -c 16385 /dev/zero > "$file"; exit 0;;
    esac
    case "$MODE" in
      ""|dotenv|shell|dns|former|violation|incomplete|mismatch|timeout|stale|late|bad-exit|recording) ;;
      *) result=fail; rc=2; step=property;;
    esac
    echo trace
    jq -n --arg at "$stamp" --arg sha "$SHA" --arg step "$step" --arg result "$result" '{
      revision:$sha, origin_host:"127.0.0.1", started_at:$at, finished_at:$at, result:$result,
      states:8, bombadil_exit:(if $step=="property" then 2 else 0 end), failed_step:($step | if . == "" then null else . end), violations:[], trace:"cookie",
      steps:("testHome form save intake projects scoping gate testSteering"|split(" ")|map({name:.,reached:true,completed:true}))
    } | if $step=="gate" then .steps[6].completed=false | .steps[7].reached=false | .steps[7].completed=false
        elif $step=="noConsoleErrors" then .violations=[{name:$step}] else . end' >"$file"
    if [[ $MODE == invalid-json ]]; then sed -i 's/"cookie"/NaN/' "$file"; fi
    if [[ $MODE == public ]]; then chmod 644 "$file"; fi
    exit "$rc";;
esac
`, { mode: 0o755 });
  }
  function run(mode = "", overrides: Record<string, string> = {}) {
    observation?.enter(mode);
    writeFileSync(env.LOG, "");
    const spawn = () => Bun.spawnSync([join(root, "usr/local/lib/omnislash-deploy/omnislash-deploy.sh")], {
      cwd: root, env: { ...env, ...overrides, SHA: sha, BEFORE: before, MODE: mode },
    });
    const p = observation ? observation.spawn(true, spawn) : spawn();
    const log = p.stdout.toString() + p.stderr.toString();
    const calls = readFileSync(env.LOG, "utf8");
    expect(log + calls).not.toMatch(/trace|cookie|unlocked/);
    return { code: p.exitCode, log, calls, head: command("git", "-C", repo, "rev-parse", "HEAD") };
  }
  observation?.ready();
  return { root, sha, before, run, observation };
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
  const { root, before, run, observation } = fixture(undefined, "refusal");
  writeFileSync(join(root, "deploy-request"), before);
  for (const mode of ["pin", "backup", "migration", "build", "restart"]) {
    const r = run(mode);
    observation?.assertions();
    expect(r.code).toBe(mode === "pin" ? 3 : 1);
    expect(r.calls).not.toMatch(/--test-journey/);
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

for (const mode of ["fail", "rolled", "violation", "incomplete", "fail-write"]) {
  test(`confirmed journey failure restores and verifies once (${mode})`, () => {
    const { root, before, sha, run } = fixture();
    const r = run(mode);
    expect(r.code).toBe(1);
    expect(r.head).toBe(before);
    expect(readFileSync(join(root, "deploy-served-sha"), "utf8").trim()).toBe(before);
    expect(r.log).toContain("candidate Jasper smoke fail");
    expect(r.log).toContain("recovery Jasper smoke pass");
    if (mode === "fail-write") expect(r.log).toContain("recording failed");
    let cursor = 0;
    for (const event of [`--expect-sha ${sha}`, `--sha ${sha} --result fail`, `git reset --keep ${before}`,
      "bun install --frozen-lockfile", `build ${before}`, "systemctl restart", "curl ", `page ${before}`,
      "mv -T", `--sha ${before} --result rolled-back`, `--expect-sha ${before}`, `--sha ${before} --result pass`]) {
      cursor = r.calls.indexOf(event, cursor);
      expect(cursor).toBeGreaterThan(-1);
      cursor++;
    }
    expect(r.calls.match(/--test-journey/g)).toHaveLength(2);
    expect(r.calls.match(/bun ops\/deploy\/migrate.ts/g)).toHaveLength(1);
    expect(r.calls).not.toMatch(/pg_restore|git push|reset --hard/);
  });
}

for (const mode of ["shell", "dns", "timeout", "mismatch", "late", "stale", "corrupt", "missing", "huge",
  "invalid-json", "public", "former", "bad-exit", "recording"]) {
  test(`investigate without restoring on uncertain smoke (${mode})`, () => {
    const { sha, run } = fixture();
    const r = run(mode);
    expect(r.code).toBe(1);
    expect(r.head).toBe(sha);
    expect(r.log).toContain(mode === "recording" ? "recording failed" : "candidate Jasper smoke error");
    expect(r.calls).not.toMatch(/git reset|--result rolled-back/);
  });
}

for (const mode of ["newline", "impossible", "absent", "old", "different", "prior-build", "runtime", "dirty", "branch", "drift",
  "request", "superseded", "apps/cli/src/db/pg/migrations/schema", "apps/cli/src/db/store.ts",
  "ops/deploy/migrate.ts", ".bun-version", "bun.lock"]) {
  test(`confirmed failure needs safe ownership and compatible proof (${mode})`, () => {
    const { sha, run } = fixture(mode.includes(".") || mode.includes("/") ? mode : undefined);
    const r = run(mode);
    expect(r.code).toBe(1);
    expect(r.log).toContain("candidate Jasper smoke fail");
    expect(r.head).toBe(sha);
    expect(r.calls).not.toContain("git reset");
  });
}

for (const mode of ["restore", "dependencies", "rebuild", "second-restart", "served", "marker",
  "second-record", "twice", "recovery-write"]) {
  test(`unverified recovery alerts without recursion (${mode})`, () => {
    const { sha, root, run, observation } = fixture(undefined, mode === "second-record" ? mode : undefined);
    const r = run(mode);
    observation?.assertions();
    expect(r.code).toBe(1);
    expect(r.log).toContain("recovery unverified");
    expect(r.calls.match(/git reset/g)).toHaveLength(1);
    const second = ["twice", "recovery-write"].includes(mode);
    expect(r.calls.match(/--test-journey/g)).toHaveLength(second ? 2 : 1);
    if (!second && mode !== "second-record") {
      expect(readFileSync(join(root, "deploy-served-sha"), "utf8").trim()).toBe(sha);
      expect(r.calls).not.toContain("--result rolled-back");
    }
  });
}

test("same revision cannot recover to itself", () => {
  const { run } = fixture();
  expect(run().code).toBe(0);
  const r = run("fail");
  expect(r.code).toBe(1);
  expect(r.calls).not.toContain("git reset");
});

test("a late start preserves the recovery window", () => {
  const { run, root } = fixture();
  const clock = join(root, "clock");
  writeFileSync(clock, "SECONDS=560\n");
  const r = run("fail", { BASH_ENV: clock });
  expect(r.code).toBe(1);
  expect(r.log).toContain("insufficient budget");
  expect(r.calls).not.toMatch(/--test-journey|git reset/);
});

test("missing served marker cannot authorize restoration", () => {
  const { run, root } = fixture();
  rmSync(join(root, "deploy-served-sha"));
  const r = run("fail");
  expect(r.code).toBe(1);
  expect(r.log).toContain("manual recovery required");
  expect(r.calls).not.toContain("git reset");
});

test("a slow rebuild cannot run recovery beyond the unit budget", () => {
  const { run, root, before } = fixture();
  const clock = join(root, "clock");
  // Advance the shell clock at the end of the restored build without sleeping.
  writeFileSync(clock, `set -T
trap 'if [[ $BASH_COMMAND == restart && -e $HOME/started ]]; then SECONDS=1180; fi' DEBUG
`);
  const r = run("fail", { BASH_ENV: clock });
  expect(r.code).toBe(1);
  expect(r.head).toBe(before);
  expect(r.calls).toContain(`build ${before}`);
  expect(r.log).toContain("budget exhausted");
  expect(r.calls.match(/systemctl restart/g)).toHaveLength(1);
  expect(r.calls).not.toContain("--result rolled-back");
});

const invocationId = "a".repeat(32);
function submit(f: ReturnType<typeof fixture>, pin = f.sha, requestId: string = crypto.randomUUID()) {
  const request = join(f.root, "deploy-request");
  const path = join(f.root, "deploy-results", requestId + ".json");
  writeFileSync(request, JSON.stringify({ version: 1, requestId, sha: pin }), { mode: 0o600 });
  return { request, path, requestId, run(mode = "", env = {}) {
    return f.run(mode, { INVOCATION_ID: invocationId, ...env });
  }, result(code: number, log: string) {
    expect(log.trim().split("\n").at(-1)).toBe(`deploy-complete request=${requestId} exit=${code}`);
    expect(statSync(join(f.root, "deploy-results")).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(path).nlink).toBe(1);
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toMatch(/trace|cookie|fixture|report|private/);
    const result = JSON.parse(raw);
    expect(result).toMatchObject({ version: 1, requestId, invocationId, requestedSha: pin, exit: code,
      target: "omnislash", unit: "omnislash-deploy.service" });
    return result;
  } };
}

test("two starts of one build require independent fresh evidence including unchanged serving", () => {
  const f = fixture();
  const paths = new Set<string>();
  for (const mode of ["", "", "wrong-build"]) {
    const job = submit(f);
    const { code, log, calls } = job.run(mode);
    expect(code).toBe(mode ? 1 : 0);
    expect(calls).toContain("page " + f.sha);
    const result = job.result(code!, log);
    paths.add(job.path);
    expect(result.resolvedSha).toBe(f.sha);
    if (mode) {
      expect(result.candidate.build).toBe("failed");
      expect(result.servingSha).toBeNull();
      expect(calls).not.toContain("--test-journey");
    } else {
      expect(result).toMatchObject({ servingSha: f.sha, outcome: "pass", candidate: {
        sha: f.sha, build: "pass", journey: "pass", recording: "recorded", startedAt: result.startedAt, finishedAt: result.finishedAt,
      } });
    }
  }
  expect(paths.size).toBe(3);
});

for (const [mode, outcome, journey, recording, restoration] of [
  ["fail-write", "failed", "fail", "failed", "verified"],
  ["restore", "failed", "fail", "recorded", "failed"],
  ["twice", "failed", "fail", "recorded", "failed"],
  ["incompatible", "failed", "fail", "recorded", "unsafe"],
  ["recording", "unverified", "pass", "failed", "none"],
  ["corrupt", "unverified", "missing", "recorded", "none"],
  ["stale", "unverified", "missing", "recorded", "none"],
  ["deploy-write", "setup-error", null, null, "none"],
] as const) test("terminal evidence separates candidate and recovery for " + mode, () => {
  const f = fixture(mode === "incompatible" ? "bun.lock" : undefined);
  const job = submit(f);
  const { code, log } = job.run(mode);
  expect(code).toBe(1);
  const result = job.result(1, log);
  expect(result).toMatchObject({ outcome, candidate: { journey, recording }, recovery: { outcome: restoration } });
  if (restoration === "verified") expect(result).toMatchObject({
    servingSha: f.before, recovery: { sha: f.before, build: "pass", journey: "pass", recording: "recorded" },
  });
  if (mode === "twice") expect(result.recovery.journey).toBe("fail");
});

test("busy, setup failure and malformed requests leave pending evidence untouched", () => {
  const f = fixture();
  const job = submit(f);
  const original = readFileSync(job.request, "utf8");
  const clock = join(f.root, "busy");
  writeFileSync(clock, 'exec 8>>"$HOME/deploy.lock"; /usr/bin/flock -n 8 || exit 1; unset BASH_ENV');
  for (const env of [{ BASH_ENV: clock }, { OMNISLASH_PG_URL: "private" }, { INVOCATION_ID: "" }]) {
    const r = job.run("", env);
    expect(r.code).toBe(1);
    expect(r.calls).not.toContain("ob deploy record");
    expect(r.log).not.toContain("deploy-complete");
    expect(readFileSync(job.request, "utf8")).toBe(original);
  }
  for (const invalid of ["{", "bad pin", original.replace("version", "extra"), original.replace("{", '{"version":1,')]) {
    writeFileSync(job.request, invalid);
    expect(job.run().code).toBe(1);
    expect(readFileSync(job.request, "utf8")).toBe(invalid);
    expect(existsSync(job.path)).toBe(false);
  }
  writeFileSync(job.request, original);
  const r = job.run("", { OMNISLASH_DEPLOY_SHA: f.before });
  expect(r.code).toBe(1);
  expect(job.result(1, r.log).outcome).toBe("conflict");
  expect(r.calls).not.toContain("bun install");
});

test("stale pin is a reported refusal even though systemd accepts its exit", () => {
  const f = fixture();
  const job = submit(f, f.before);
  const r = job.run();
  expect(r.code).toBe(3);
  expect(job.result(3, r.log)).toMatchObject({ outcome: "stale", resolvedSha: f.sha, servingSha: null });
});

for (const intended of [0, 3]) test("sync failure invalidates visible receipt for intended exit " + intended, () => {
  const f = fixture();
  const pin = intended ? f.before : f.sha;
  const job = submit(f, pin);
  writeFileSync(join(f.root, "sitecustomize.py"), `
import os, stat
sync = os.fsync
def fail_directory(fd):
    if stat.S_ISDIR(os.fstat(fd).st_mode): raise OSError()
    sync(fd)
os.fsync = fail_directory
`);
  const r = job.run("", { PYTHONPATH: f.root });
  expect(r.code).toBe(1);
  expect(r.calls).not.toContain("git reset");
  expect(r.log).not.toContain("deploy-complete");
  const raw = readFileSync(job.path, "utf8");
  expect(JSON.parse(raw).exit).toBe(intended);
  const replay = submit(f, pin, job.requestId).run();
  expect(replay.code).toBe(1);
  expect(replay.calls).not.toMatch(/--test-journey|git fetch|ob deploy record/);
  expect(existsSync(job.request)).toBe(true);
  expect(replay.log).not.toContain("deploy-complete");
  expect(readFileSync(job.path, "utf8")).toBe(raw);
});

test("unsafe result directory and interrupted publication never supply a result", () => {
  for (const unsafe of [true, false]) {
    const f = fixture();
    const job = submit(f);
    if (unsafe) symlinkSync(f.root, join(f.root, "deploy-results"));
    else writeFileSync(join(f.root, "sitecustomize.py"), "import os\nlink = os.link\nos.link = lambda *args: os._exit(1) if str(args[1]).endswith('.json') else link(*args)\n");
    const r = job.run("", unsafe ? {} : { PYTHONPATH: f.root });
    expect(r.code).toBe(1);
    expect(r.log).not.toContain("deploy-complete");
    expect(existsSync(job.path)).toBe(false);
  }
});

for (const mode of ["accepted", "timeout", "error"]) test("installed result precedes start reply " + mode, async () => {
  const f = fixture();
  const requestId = crypto.randomUUID();
  let completed = false;
  const kick = kickLiveDeploy({} as Store, { requestId, sha: f.sha }, {
    env: { OMNISLASH_API_DEPLOY_ENABLED: "1", OMNISLASH_DEPLOY_REQUEST_FILE: join(f.root, "deploy-request") },
    run: async args => {
      if (args[1] === "is-active") return { code: 3, stdout: "inactive", stderr: "" };
      const r = f.run("fail-write", { INVOCATION_ID: invocationId });
      expect(r.code).toBe(1);
      expect(r.log).toContain(`deploy-complete request=${requestId} exit=1`);
      const receipt = JSON.parse(readFileSync(join(f.root, "deploy-results", requestId + ".json"), "utf8"));
      expect(receipt).toMatchObject({ requestId, requestedSha: f.sha, servingSha: f.before,
        candidate: { journey: "fail", recording: "failed" }, recovery: { outcome: "verified" } });
      completed = true;
      return { code: mode === "error" ? 1 : 0, timedOut: mode === "timeout", stdout: "", stderr: "" };
    },
  });
  if (mode === "accepted") expect(await kick).toMatchObject({ kicked: true });
  else await expect(kick).rejects.toThrow("deployment unresolved");
  expect(completed).toBe(true);
});

test("failed revision lookup discards git output and reports refusal", () => {
  const job = submit(fixture());
  const r = job.run("revision");
  expect(r.code).toBe(1);
  expect(job.result(1, r.log)).toMatchObject({ resolvedSha: null, outcome: "refused" });
});

test("request lookup errors cannot select an unpinned deployment", () => {
  const f = fixture();
  for (const parent of ["pg", "nonexistent"]) {
    const r = f.run("", { OMNISLASH_DEPLOY_REQUEST_FILE: join(f.root, parent, "deploy-request") });
    expect(r.code).toBe(1);
    expect(r.calls).not.toMatch(/git fetch|ob deploy record|--test-journey/);
    expect(r.log).not.toContain("deploy-complete");
  }
});

test("termination before request removal cannot publish a terminal result", () => {
  const f = fixture();
  const job = submit(f);
  const hook = join(f.root, "interrupt");
  writeFileSync(hook, `unset BASH_ENV
trap 'if [[ $BASH_COMMAND == "rm "* && -n $request_id ]]; then trap - DEBUG; kill -TERM "$$"; fi' DEBUG
`);
  const r = job.run("", { BASH_ENV: hook });
  expect(r.log).not.toContain("deploy-complete");
  expect(existsSync(job.request)).toBe(true);
  expect(existsSync(job.path)).toBe(false);
  expect(r.calls).not.toContain("git fetch");
});
