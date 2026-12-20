import { expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { authenticate, loadScopedTokens } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { loadApiToken } from "../../../apps/cli/src/api/token.ts";

import type { Profile } from "../../../ops/credentials/check.ts";
const checker = resolve(import.meta.dir, "../../../ops/credentials/check.ts");

test.skipIf(process.platform !== "linux")("offline profile checks are silent, read-only and reject unsafe bundles", () => {
  const home = mkdtempSync(resolve(tmpdir(), "credentials-"));
  try {
    const env = { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", HOME: home, PATH: process.env.PATH };
    const write = (name: string, value: string | Buffer) => {
      const path = resolve(home, name);
      writeFileSync(path, value, { mode: 0o600 });
      return path;
    };
    const cert = resolve(home, "leaf");
    const key = resolve(home, "key");
    const tls = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-subj", "/CN=synthetic.invalid", "-days", "1", "-keyout", key, "-out", cert], { env, cwd: home });
    expect(tls.exitCode).toBe(0);
    chmodSync(key, 0o600);
    chmodSync(cert, 0o644);
    const master = Buffer.alloc(32, 42).toString("base64");
    const common = {
      OMNISLASH_PG_URL_FILE: write("pg", "postgresql://user:canary@db.invalid/app?sslmode=require\n"),
      OMNISLASH_MASTER_KEY_FILE: write("master", master),
    };
    const web = { ...common, OMNISLASH_WEB_TLS_CERT: cert, OMNISLASH_WEB_TLS_KEY: key };
    const token = write(".ob_api_token", "old-canary");
    const scoped = write("scoped", "[]");
    const api = { ...web, OB_API_TOKEN_FILE: token, OB_API_TOKENS_FILE: scoped };
    write(".env", "OMNISLASH_PG_URL=dotenv-canary\n");
    write(".ob_api_tokens.json", "broken-default");
    function snapshot() {
      return readdirSync(home).sort().map(name => {
        const path = resolve(home, name);
        const stat = lstatSync(path);
        return [name, stat.mode, stat.ino, stat.ctimeMs, stat.isFile() && readFileSync(path)];
      });
    }
    function check(profile: Profile | "unknown-canary", settings: Record<string, string>, error?: string) {
      const before = snapshot();
      const result = Bun.spawnSync([process.execPath, "--no-env-file", checker, profile], { env: { ...env, ...settings }, cwd: home });
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toBe(error ? error + "\n" : "");
      expect(result.exitCode).toBe(error ? 1 : 0);
      expect(snapshot()).toEqual(before);
    }
    check("deploy", common);
    check("ob-web", web);
    check("api", { ...web, OB_API_TOKEN_FILE: token });
    check("unknown-canary", api, "profile");
    check("api", web, "OB_API_TOKEN_FILE");
    check("ob-web", common, "OMNISLASH_WEB_TLS_CERT");
    check("deploy", { ...common, OMNISLASH_PG_URL: "override-canary" }, "OMNISLASH_PG_URL");
    for (const [field, path] of Object.entries(api)) {
      check("api", { ...api, [field]: "relative" }, field);
      check("api", { ...api, [field]: resolve(home, "absent") }, field);
      if (path === cert) continue;
      chmodSync(path, 0o640);
      check("api", api, field);
      chmodSync(path, 0o600);
    }
    check("deploy", { ...common, OMNISLASH_MASTER_KEY_FILE: write("padded ", master) }, "OMNISLASH_MASTER_KEY_FILE");
    const link = resolve(home, "link");
    symlinkSync(token, link);
    check("api", { ...api, OB_API_TOKEN_FILE: link }, "OB_API_TOKEN_FILE");
    unlinkSync(link);
    const encoded = write("encoded", "postgres://user:p%40ss@db.invalid:5432/my%20app");
    check("deploy", { ...common, OMNISLASH_PG_URL_FILE: encoded });
    const ipv6 = write("ipv6", "postgres://u:p%5D@[::1]/caf%C3%A9");
    check("deploy", { ...common, OMNISLASH_PG_URL_FILE: ipv6 });
    for (const bad of [
      "postgres://u:p]@db.invalid/app",
      "postgres://u:p[@db.invalid/app",
      "postgres://u:p@@db.invalid/app",
      "postgres://u/x:pw@db.invalid/app",
      "postgres://db.invalid/app\u0085",
      "postgres://db.invalid/café",
      Buffer.concat([Buffer.from("postgres://db.invalid/app"), Buffer.from([0xff])]),
      "\uFEFFpostgres://db.invalid/app",
      "postgres://db.invalid/a/../b",
      "postgres://db.invalid/a/%2E%2e/b",
      "postgres://db.invalid/app%ff",
      "postgres://db.invalid/app%",
      "postgres://db%2Finvalid/app",
      "postgres://one,two/app",
      "http://host/db",
      "postgres:///db",
      "postgres://host/",
      "postgres://host:005432/app",
      "postgres://host/db?host=other",
    ]) {
      check("deploy", { ...common, OMNISLASH_PG_URL_FILE: write("bad", bad) }, "OMNISLASH_PG_URL_FILE");
    }
    check("deploy", { ...common, OMNISLASH_MASTER_KEY_FILE: write("bad", "invalid-canary") }, "OMNISLASH_MASTER_KEY_FILE");
    check("api", { ...api, OB_API_TOKEN_FILE: write("bad", "  ") }, "OB_API_TOKEN_FILE");
    check("api", { ...api, OB_API_TOKENS_FILE: write("bad", "[{}]") }, "OB_API_TOKENS_FILE");
    const other = resolve(home, "other");
    expect(Bun.spawnSync(["openssl", "genrsa", "-out", other, "2048"], { env, cwd: home }).exitCode).toBe(0);
    chmodSync(other, 0o600);
    check("ob-web", { ...web, OMNISLASH_WEB_TLS_KEY: other }, "OMNISLASH_WEB_TLS_KEY");

    function verify(active: string, retired: string) {
      check("api", api);
      const admin = loadApiToken(token).token!;
      const load = () => loadScopedTokens(scoped);
      expect(authenticate(active, admin, load).ok).toBe(true);
      expect(authenticate(retired, admin, load).ok).toBe(false);
      expect(readFileSync(common.OMNISLASH_MASTER_KEY_FILE, "utf8")).toBe(master);
    }
    const prior = readFileSync(token, "utf8");
    verify(prior, "new-canary");
    renameSync(write("next", "new-canary"), token);
    verify("new-canary", prior);
    renameSync(write("rollback", prior), token);
    verify(prior, "new-canary");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
