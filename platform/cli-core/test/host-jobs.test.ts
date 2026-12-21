import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { daemonJobs } from "../../cli-coord/src/commands/coord";

const repo = resolve(import.meta.dir, "../../..");
const read = (file: string) => readFileSync(file, "utf8");
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "jobs-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const units = () => root + "/etc/systemd/system/";
const helper = () => root + "/usr/local/lib/omnislash/job-report";
function put(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body, { mode: 0o755 });
  return file;
}
function run(cmd: string[], env: Record<string, string> = {}) {
  const r = Bun.spawnSync(cmd, { cwd: root, env: { PATH: root + ":/usr/bin:/bin", STATE_DIRECTORY: root, ...env } });
  return { code: r.exitCode, output: r.stdout.toString() + r.stderr.toString() };
}
const install = (DESTDIR = root) => run(["bash", repo + "/ops/jobs/install.sh"], { DESTDIR });
const names = ["backup", "alerts", "creds-check", "ci-main", "tunnel-check", "gmail-sync", "cal-sync", "whatsapp-sync", "whatsapp-bridge"];
const pad = (n: number) => String(n).padStart(2, "0");

test("repeat staging matches server commands, schedules and service identity", () => {
  for (let i = 0; i < 2; i++) expect(install().code).toBe(0);
  const expected: string[] = [];
  function check(id: string, args: string, schedule?: string) {
    const base = "omnislash-" + id;
    expected.push(base + ".service");
    const service = read(units() + base + ".service");
    for (const line of read(repo + "/ops/services/omnislash-api.service").split("\n")) {
      if (/^(User|Group|WorkingDirectory|EnvironmentFile|ExecStartPre)=|^Environment=(HOME|OMNISLASH_(DIR|STORE|PG_URL_FILE|MASTER_KEY_FILE|API_BIND)|OB_API_TOKEN_FILE)=/.test(line)) {
        expect(service.split("\n")).toContain(line);
      }
    }
    expect(service.split("\n")).toContain("ExecStart=/usr/local/bin/ob " + args);
    expect(service).toContain("ExecStopPost=-/usr/local/lib/omnislash/job-report stopped " + id);
    expect(service).toContain("ExecStartPost=-/usr/local/lib/omnislash/job-report recovered " + id);
    if (!schedule) {
      expect(service).toContain("Restart=always");
      return;
    }
    expected.push(base + ".timer");
    expect(read(units() + base + ".timer").split("\n")).toContain("OnCalendar=" + schedule);
  }
  const source = daemonJobs(root);
  for (const id of names) {
    const { args, opts } = source.find(j => j.job === id)!;
    const c = opts.calendar;
    const schedule = c ? `*-*-${opts.dayOfMonth ? pad(opts.dayOfMonth) : "*"} ${pad(c.hour)}:${pad(c.minute)}:00`
      : opts.interval === 3600 ? "hourly" : opts.interval === 60 ? "*-*-* *:*:00"
      : opts.interval ? `*-*-* *:0/${opts.interval / 60}:00` : undefined;
    check(id, args.slice(1).join(" "), schedule);
  }
  check("snapshot", "db snapshot", "hourly");
  check("doctor", "doctor", "*-*-* 06:00:00");
  for (const suffix of ["timer", "service"]) {
    expect(read(units() + "omnislash-doctor." + suffix)).toContain("ConditionPathExists=/etc/omnislash/doctor.enabled");
  }
  expect(readdirSync(units()).sort()).toEqual(expected.sort());
  expect(statSync(helper()).mode & 0o777).toBe(0o755);
  for (const f of expected) expect(statSync(units() + f).mode & 0o777).toBe(0o644);
  if (Bun.which("systemd-analyze")) {
    for (const bin of ["bin/ob", "lib/omnislash/preflight.sh"]) put(root + "/usr/local/" + bin, "#!/bin/sh\nexit 0");
    const paths = expected.map(f => put(root + "/" + f, read(units() + f).replaceAll("/usr/local/", root + "/usr/local/")));
    const result = run(["systemd-analyze", "verify", ...paths], { SYSTEMD_UNIT_PATH: root + ":" });
    expect(result.code, result.output).toBe(0);
  }
});

test("API preflight works with default bind and port and fixture site files", () => {
  expect(install().code).toBe(0);
  const service = read(units() + "omnislash-doctor.service");
  const env: Record<string, string> = {};
  for (const line of service.split("\n")) {
    if (!line.startsWith("Environment=")) continue;
    for (const assignment of line.slice(12).split(" ")) {
      const [key, value] = assignment.split("=");
      env[key!] = value!;
    }
  }
  const input = put(root + "/fixture", "fixture");
  chmodSync(input, 0o600);
  for (const page of ["about", "privacy", "terms"]) put(root + "/" + page + ".html", "fixture");
  for (const key of ["OMNISLASH_PG_URL_FILE", "OMNISLASH_MASTER_KEY_FILE", "OB_API_TOKEN_FILE"]) env[key] = input;
  const result = run(["bash", repo + "/ops/services/preflight.sh", "api"], {
    ...env, OMNISLASH_WEB_TLS_CERT: input, OMNISLASH_WEB_TLS_KEY: input, OMNISLASH_CONSENT_DIR: root,
  });
  expect(result.code, result.output).toBe(0);
});

test("reject live, redirected and conflicting destinations before copying", () => {
  for (const path of ["", "/", "/tmp/..", "relative"]) expect(install(path).code).not.toBe(0);
  const conflict = put(units() + "omnislash-snapshot.timer", "operator");
  expect(install().code).not.toBe(0);
  expect(read(conflict)).toBe("operator");
  expect(readdirSync(units())).toHaveLength(1);
  symlinkSync(root, root + "/usr");
  expect(install().output).toContain("symlink");
});

test("failure and recovery hooks preserve job status and disclose only fixed diagnostics", () => {
  expect(install().code).toBe(0);
  put(root + "/logger", '#!/bin/sh\necho "$@"\nexit "$LOG_STATUS"');
  put(root + "/ob", '#!/bin/sh\necho SECRET >&2\nexit "$STATUS"');
  const service = read(units() + "omnislash-snapshot.service");
  expect(service).toContain("StandardOutput=null\nStandardError=null");
  function tick(status: number, logStatus = 0) {
    const start = service.match(/^ExecStart=\/usr\/local\/bin\/(.+)$/m)![1]!;
    const job = run(start.split(" "), { STATUS: String(status) });
    const hook = job.code ? "ExecStopPost" : "ExecStartPost";
    // systemd ignores the reporter exit only with the leading minus.
    const line = service.split(hook + "=")[1]!.split("\n")[0]!;
    const command = line.replace(/^-?\/usr\/local\//, root + "/usr/local/");
    const report = run(command.split(" "), {
      LOG_STATUS: String(logStatus), SITE_TOKEN: "SECRET",
      SERVICE_RESULT: job.code ? "exit-code" : "success",
    });
    expect(job.output).toContain("SECRET");
    expect(report.output).not.toContain("SECRET");
    return { status: line.startsWith("-") ? job.code : report.code, report };
  }
  expect(tick(0).report.output).toBe("");
  expect(tick(17, 1).status).toBe(17);
  expect(existsSync(root + "/snapshot.failed")).toBe(false);
  const failed = tick(17);
  expect(failed.status).toBe(17);
  expect(failed.report.output).toContain("snapshot failed");
  expect(tick(0, 1).report.code).toBe(1);
  expect(tick(0).report.output).toContain("snapshot recovered");
  expect(tick(0).report.output).toBe("");
  expect(run([helper(), "stopped", "../SECRET"]).code).toBe(2);
  expect(run([helper(), "stopped", "whatsapp-bridge"], { SERVICE_RESULT: "success" }).output).toBe("");
  expect(run([helper(), "stopped", "whatsapp-bridge"], { SERVICE_RESULT: "signal", LOG_STATUS: "0" }).output).toContain("whatsapp-bridge failed");
});

test("synthetic hourly freshness and rollback require one writer", () => {
  expect(install().code).toBe(0);
  const timer = "omnislash-snapshot.timer";
  const service = read(units() + timer.replace(".timer", ".service"));
  const command = service.match(/^ExecStart=\/usr\/local\/bin\/(.+)$/m)![1]!;
  put(root + "/ob", '#!/bin/sh\n[ "$*" = "db snapshot" ] && echo "$NOW" > last');
  const script = put(root + "/writer", `#!/bin/sh
case $1 in
  start) mkdir active && echo "$2" > active/name ;;
  stop) [ "$(cat active/name)" = "$2" ] && rm active/name && rmdir active ;;
  tick) [ "$(cat active/name)" = "$2" ] && NOW="$3" ${command} ;;
  fresh) last=$(cat last) && [ "$last" -le "$2" ] && [ "$(($2-last))" -lt 3600 ] ;;
esac`);
  const ok = (...args: string[]) => run([script, ...args]).code === 0;
  expect(read(units() + timer)).toContain("OnCalendar=hourly");
  expect(ok("start", "old")).toBe(true);
  expect(ok("start", timer)).toBe(false);
  expect(ok("stop", "old") && ok("start", timer)).toBe(true);
  expect(ok("tick", timer, "3600") && ok("fresh", "3610")).toBe(true);
  expect(ok("fresh", "7201")).toBe(false);
  expect(ok("start", "old")).toBe(false);
  expect(ok("stop", timer) && ok("start", "old")).toBe(true);
  expect(ok("tick", timer, "7202")).toBe(false);
  expect(ok("tick", "old", "7202")).toBe(true);
});
