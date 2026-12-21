import { expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cmdDaemon, systemdUserDir, type DaemonSpawn } from "../../cli-coord/src/commands/coord.ts";

const root = realpathSync(resolve(import.meta.dir, "../../.."));
const read = (path: string) => readFileSync(path, "utf8");

function schedules(home: string, platform: "linux" | "darwin", run: (...args: string[]) => string) {
  const linux = platform === "linux";
  const dir = linux ? systemdUserDir(home) : join(home, "Library/LaunchAgents");
  mkdirSync(dir, { recursive: true });
  const prior = linux ? "omnislash-role-tick.timer" : "com.omnislash.role-tick.plist";
  const serviceName = "omnislash-role-tick.service";
  const baseline: Record<string, string> = linux ? {
    [prior]: `[Timer]\nUnit=${serviceName}\nOnBootSec=60s\n[Install]\nWantedBy=timers.target\n`,
    [serviceName]: `[Service]\nType=oneshot\nExecStart=${join(home, ".local/bin/ob")} role tick\n`,
  } : { [prior]: "previous schedule" };
  for (const [name, contents] of Object.entries(baseline)) writeFileSync(join(dir, name), contents);
  const enabled = new Set([linux ? prior : join(dir, prior)]);
  const before = [...enabled];
  let active = [...enabled];
  const registrations: string[] = [];
  const spawn: DaemonSpawn = (cmd) => {
    const id = cmd.at(-1)!;
    expect(cmd[0]).toBe(linux ? "systemctl" : "launchctl");
    if (linux) expect(cmd[1]).toBe("--user");
    const action = cmd[linux ? 2 : 1];
    if (action === "enable" || action === "load") {
      expect(cmd).toContain(linux ? "--now" : "-w");
      registrations.push(id);
      enabled.add(id);
      if (!linux || !active.includes(id)) active.push(id);
    } else if (action === "disable" || action === "unload") {
      enabled.delete(id);
      active = active.filter((name) => name !== id);
    } else expect(action).toBe("daemon-reload");
    return { ok: true, stdout: "", stderr: "" };
  };
  const daemon = (action: string) => cmdDaemon({ args: [action], mode: "json" }, { home, platform, spawn });
  const jobs = [
    ["role-tick", "role", "tick", 900],
    ["settle-sweep", "t3", "settle-sweep", 1800],
  ] as const;
  const ids = jobs.map(([name]) => linux ? `omnislash-${name}.timer` : join(dir, `com.omnislash.${name}.plist`));
  const saved = readdirSync(dir).map((name) => ({ name, contents: read(join(dir, name)) }));
  daemon("install");
  expect(registrations.splice(0).sort()).toEqual(ids);
  expect(active.sort()).toEqual(ids);
  active = [...enabled]; // New user session starts only persisted registrations.
  expect(active.sort()).toEqual(ids);
  for (const [i, [name, command, sub, interval]] of jobs.entries()) {
    const id = ids[i]!;
    const definition = read(linux ? join(dir, id) : id);
    let argv: string[];
    if (linux) {
      expect(definition).toContain("WantedBy=timers.target");
      expect(definition).toContain(`OnBootSec=${interval}s`);
      expect(definition).toContain(`OnUnitActiveSec=${interval}s`);
      const service = id.replace(/\.timer$/, ".service");
      expect(definition).toContain(`Unit=${service}`);
      argv = read(join(dir, service)).match(/^ExecStart=(.+)$/m)![1]!.split(" ");
    } else {
      expect(definition).toContain(`<string>com.omnislash.${name}</string>`);
      expect(definition).toMatch(new RegExp(`<key>StartInterval</key>\\s*<integer>${interval}</integer>`));
      const args = definition.split("<key>ProgramArguments</key>")[1]!.split("</array>")[0]!;
      argv = [...args.matchAll(/<string>(.*?)<\/string>/g)].map((m) => m[1]!);
    }
    expect(argv).toEqual([join(home, ".local/bin/ob"), command, sub]);
    run(...argv);
  }
  daemon("install");
  expect(registrations.splice(0).sort()).toEqual(ids);
  expect(active.sort()).toEqual(ids);
  daemon("uninstall");
  expect(active).toEqual([]);
  expect(enabled.size).toBe(0);
  expect(readdirSync(dir)).toEqual([]);
  for (const { name, contents } of saved) writeFileSync(join(dir, name), contents);
  expect(readdirSync(dir).sort()).toEqual(Object.keys(baseline).sort());
  for (const [name, contents] of Object.entries(baseline)) expect(read(join(dir, name))).toBe(contents);
  if (linux) {
    spawn(["systemctl", "--user", "daemon-reload"]);
    spawn(["systemctl", "--user", "enable", "--now", prior]);
  } else {
    spawn(["launchctl", "load", "-w", join(dir, prior)]);
  }
  expect([...enabled]).toEqual(before);
  expect(active).toEqual(before);
}

test("standalone client dispatches once and restores links and both user schedules", () => {
  const home = realpathSync(mkdtempSync("/tmp/client-parity-"));
  const bin = join(home, ".local/bin");
  const ob = join(bin, "ob");
  const rules = join(home, "rules");
  const project = join(rules, "demo");
  const plugins = join(home, "plugins.json");
  const events = join(home, "events");
  const codex = join(home, ".codex");
  const link = join(codex, "skills/ob-architect");
  const target = join(root, "skills/ob-architect");
  function run(...cmd: string[]) {
    const result = Bun.spawnSync(cmd, {
      cwd: home,
      env: {
        HOME: home, CODEX_HOME: codex, XDG_CONFIG_HOME: join(home, ".config"),
        PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
        OB_REMOTE: "0", OMNISLASH_API: "", OB_PLUGINS_FILE: plugins,
        OB_SERVERS_FILE: join(home, "absent-servers"), OMNISLASH_API_URL_FILE: join(home, "absent-url"),
        OB_T3_CREDENTIAL_FILE: join(home, "absent-credential"),
        OMNISLASH_STORE: "sqlite", OMNISLASH_DB: join(home, "client.sqlite"), OMNISLASH_DB_CREATE: "1",
      },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString() || result.stdout.toString());
    return result.stdout.toString();
  }
  try {
    mkdirSync(join(project, "verify"), { recursive: true });
    writeFileSync(join(project, "AGENTS.md"), "Read verify/README.md");
    writeFileSync(join(project, "verify/README.md"), "Run demo checks");
    run("/bin/bash", join(root, "ops/client/install.sh"), bin, rules);
    expect(JSON.parse(run(ob, "project", "rules", "demo", "--json")).rules).toBe("Read verify/README.md");
    expect(read(join(project, "verify/README.md"))).toBe("Run demo checks");
    mkdirSync(join(home, "dev"));
    symlinkSync(root, join(home, "dev/omnislash"));
    mkdirSync(join(home, ".claude"));
    mkdirSync(join(home, ".gemini/config"), { recursive: true });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(home, "absent-donor/skills/ob-architect"), link);
    const previous = readlinkSync(link);
    const check = () => {
      if (realpathSync(link) !== target) throw new Error("foreign skill");
    };
    expect(check).toThrow();
    unlinkSync(link);
    run(ob, "skills", "doctor", "--fix", "--json");
    check();
    for (const dir of [dirname(link), join(home, ".claude/skills"), join(home, ".gemini/config/skills")]) {
      for (const name of readdirSync(join(root, "skills"))) {
        if (!existsSync(join(root, "skills", name, "SKILL.md"))) continue;
        expect(realpathSync(join(dir, name))).toBe(join(root, "skills", name));
      }
    }

    // Preload the seam inside each installed CLI process, including scheduler invocations.
    writeFileSync(join(home, "fake.ts"), `
      import { installFakeT3 } from ${JSON.stringify(join(root, "apps/cli/test/fake-t3.ts"))};
      import { appendFileSync } from "node:fs";
      const fake = installFakeT3([process.cwd()]);
      process.on("exit", () => appendFileSync("events", JSON.stringify({
        entry: process.argv[1], args: process.argv.slice(2), launches: fake.launches, sends: fake.sends
      }) + "\\n"));
    `);
    writeFileSync(join(bin, "bun"), '#!/bin/bash\nexec "' + process.execPath + '" --preload "$HOME/fake.ts" "$@"\n', { mode: 0o755 });
    run("git", "init", "--quiet");
    run(ob, "t3", "team", "add", "demo");
    run(ob, "project", "add", "demo", "--team", "demo", "--kind", "side");
    expect(run(ob, "send", "demo", "architect", "sample dispatch")).toContain("run 1 opened");
    writeFileSync(plugins, JSON.stringify({ plugins: [join(root, "apps/cli/test/fixtures/plugins/hello.ts")] }));
    expect(run(ob, "greet", "site")).toContain("hello, site");
    unlinkSync(plugins);
    expect(() => run(ob, "greet", "site")).toThrow("unknown command 'greet'");
    for (const platform of ["linux", "darwin"] as const) schedules(home, platform, run);
    const calls: { entry: string; args: string[]; launches: { message: string }[]; sends: unknown[] }[] = read(events).trim().split("\n").map((line) => JSON.parse(line));
    expect([...new Set(calls.map((c) => c.entry))]).toEqual([join(root, "apps/cli/src/index.ts")]);
    expect(calls.flatMap((c) => c.launches)).toEqual([expect.objectContaining({ message: expect.stringContaining("sample dispatch") })]);
    expect(calls.flatMap((c) => c.sends)).toEqual([]);
    expect(calls.slice(-4).map((c) => c.args)).toEqual([
      ["role", "tick"], ["t3", "settle-sweep"], ["role", "tick"], ["t3", "settle-sweep"],
    ]);
    unlinkSync(link);
    symlinkSync(previous, link);
    expect(readlinkSync(link)).toBe(previous);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
