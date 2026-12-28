import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(path, "utf8");
let root: string;
const put = (path: string, data = "fixture", mode = 0o600) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { mode });
  return path;
};
function run(cmd: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(cmd, { cwd: root, env: { PATH: "/usr/bin:/bin", ...env } });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}
const install = () => run(["/bin/bash", join(repo, "ops/services/install.sh")], { DESTDIR: root });
const shim = () => root + "/usr/local/bin/ob";
const units = () => root + "/etc/systemd/system/";
const helper = () => root + "/usr/local/lib/omnislash/preflight.sh";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "services-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("repeat installation preserves operator files and matches deploy restart and entry commands", () => {
  const site = ["api", "ob-web"].map(name => put(root + "/etc/omnislash/" + name + ".env", "SITE=$(exit 99)"));
  for (let i = 0; i < 2; i++) expect(install().code).toBe(0);
  for (const path of site) {
    expect(read(path)).toBe("SITE=$(exit 99)");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  }
  const deploy = read(join(repo, "ops/deploy/omnislash-deploy.sh"));
  const names = ["omnislash-api.service", "omnislash-ob-web.service"];
  expect(readdirSync(units()).sort()).toEqual(names);
  expect(deploy).toContain('sudo -n /usr/bin/systemctl restart "$api" "$web"');
  for (const path of [helper(), shim()]) expect(statSync(path).mode & 0o777).toBe(0o755);
  const bun = put(root + "/usr/local/bin/bun", '#!/bin/bash\nprintf "%s\\0" "$@"\nexit 37\n', 0o755);
  const check = (cmd: string[], entry: string, args: string[] = []) => {
    const result = run([...cmd, ...args]);
    expect(result.code).toBe(37);
    expect(result.out.split("\0")).toEqual(["--no-env-file", "/opt/omnislash/apps/" + entry, ...args, ""]);
    expect(statSync(join(repo, "apps", entry)).isFile()).toBe(true);
  };
  check([put(root + "/ob", read(shim()).replace("/usr/local/bin/bun", bun), 0o755)], "cli/src/index.ts", ["", "a b", "*", "--help"]);
  for (const name of names) {
    const api = name === names[0];
    const role = api ? "api" : "ob-web";
    expect(deploy).toContain((api ? "api=" : "web=") + name);
    const path = units() + name;
    expect(statSync(path).mode & 0o777).toBe(0o644);
    const unit = read(path);
    for (const line of ["User=omnislash", "Group=omnislash", "WorkingDirectory=/opt/omnislash",
      "Environment=HOME=/home/omnislash", "After=network-online.target", "Restart=on-failure",
      "StandardOutput=journal", "StandardError=journal", "EnvironmentFile=/etc/omnislash/" + role + ".env",
      "ExecStartPre=/usr/local/lib/omnislash/preflight.sh " + role,
      api ? "Environment=OMNISLASH_API_BIND=127.0.0.1 OMNISLASH_API_PORT=5050" : "Environment=HOST=127.0.0.1 PORT=5070",
      ...read(join(repo, "ops/deploy/omnislash-deploy.service")).split("\n").filter(s => s.startsWith("Environment=OMNISLASH_")),
    ]) expect(unit.split("\n")).toContain(line);
    if (api) {
      expect(unit).toContain("OMNISLASH_API_DEPLOY_ENABLED=0");
      expect(unit).not.toContain("NoNewPrivileges=yes");
    }
    const staged = unit.replaceAll("/usr/local/", root + "/usr/local/");
    check(staged.match(/^ExecStart=(.+)$/m)![1]!.split(" "), api ? "cli/src/api/serve.ts" : "ob-dashboard/serve.ts");
    if (Bun.which("systemd-analyze")) {
      const verify = run(["systemd-analyze", "verify", put(root + "/" + name, staged)]);
      expect(verify.code, verify.err).toBe(0);
    }
  }
});

test("foreign shim or dangling symlink aborts before unit writes", () => {
  put(shim(), "foreign");
  expect(install().code).not.toBe(0);
  expect(read(shim())).toBe("foreign");
  rmSync(shim());
  symlinkSync(root + "/absent", shim());
  expect(install().code).not.toBe(0);
  expect(readdirSync(root)).toEqual(["usr"]);
});

for (const role of ["api", "ob-web"]) {
  test(role + " requires both TLS files, private store files and its own inputs", () => {
    expect(install().code).toBe(0);
    const api = role === "api";
    const port = api ? "OMNISLASH_API_PORT" : "PORT";
    const env: Record<string, string> = {
      [port]: "5070", OMNISLASH_STORE: "postgres",
      OMNISLASH_PG_URL_FILE: put(root + "/pg", "postgres://localhost/test"),
      OMNISLASH_MASTER_KEY_FILE: put(root + "/key", Buffer.alloc(32).toString("base64")),
      OMNISLASH_WEB_TLS_CERT: put(root + "/cert"),
      OMNISLASH_WEB_TLS_KEY: put(root + "/tls"),
    };
    if (api) Object.assign(env, {
      OMNISLASH_API_BIND: "127.0.0.1", OB_API_TOKEN_FILE: put(root + "/token"), OMNISLASH_CONSENT_DIR: root,
    });
    const assets = api ? ["about.html", "privacy.html", "terms.html"] :
      ["apps/ob-dashboard/dist/server/server.js", "apps/ob-dashboard/dist/client/sw.js"];
    const start = (values: Record<string, string>) => run([helper(), role], values);
    for (const asset of assets) {
      expect(start(env).code).not.toBe(0);
      put(join(root, asset));
    }
    expect(start(env).code).toBe(0);
    for (const key of Object.keys(env)) {
      const missing = { ...env };
      delete missing[key];
      expect(start(missing).code, key).not.toBe(0);
      expect(start({ ...env, [key]: "   " }).code, key).not.toBe(0);
    }
    for (const value of ["0", "65536", "-1", "1e3", "1+1", "99999999999999999999"]) {
      expect(start({ ...env, [port]: value }).code).not.toBe(0);
    }
    for (const key of ["OMNISLASH_PG_URL", ...Object.keys(env).filter(k => k.endsWith("_FILE") || k.includes("_TLS_"))]) {
      const result = start({ ...env, [key]: root + "/secret-canary" });
      expect(result.code).not.toBe(0);
      expect(result.out + result.err).not.toContain("secret-canary");
    }
    if (process.getuid?.() !== 0) {
      chmodSync(root + "/tls", 0);
      expect(start(env).code).not.toBe(0);
    }
  });
}
