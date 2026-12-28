import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = realpathSync(resolve(import.meta.dir, "../../.."));
const roles = ["ob-architect", "ob-muse", "ob-sentinel", "ob-spinoff", "ob-land", "ob-skeptical-review"];

test("standalone doctor links public skills beside independent project rules and preserves conflicts", () => {
  const home = realpathSync(mkdtempSync("/tmp/client-roles-"));
  const bin = join(home, "bin");
  const ob = join(bin, "ob");
  const rules = join(home, "rules");
  const project = join(rules, "demo");
  const skills = join(root, "skills");
  const codex = join(home, "custom-codex");
  const providers = {
    claude: join(home, ".claude/skills"),
    codex: join(codex, "skills"),
    agyLinks: join(home, ".gemini/config/skills"),
  };
  const config = join(dirname(providers.agyLinks), "skills.json");
  const settings = join(codex, "config.toml");
  const db = join(home, "scratch.sqlite");
  function run(...cmd: string[]) {
    const result = Bun.spawnSync(cmd, {
      cwd: home,
      env: {
        HOME: home, CODEX_HOME: codex, XDG_CONFIG_HOME: join(home, ".config"),
        PATH: process.env.PATH, OB_REMOTE: "0", OMNISLASH_API: "",
        OB_SERVERS_FILE: join(home, "absent-servers"), OMNISLASH_API_URL_FILE: join(home, "absent-url"),
        OMNISLASH_STORE: "sqlite", OMNISLASH_DB: db, OMNISLASH_DB_CREATE: "1",
      },
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString();
  }
  const doctor = () => JSON.parse(run(ob, "skills", "doctor", "--fix", "--json"));
  try {
    // Invalid values fail locally if Bun dotenv or either default file wins discovery.
    mkdirSync(join(home, ".config/ob"), { recursive: true });
    writeFileSync(join(home, ".config/ob/servers.jsonc"), "invalid servers");
    writeFileSync(join(home, ".omnislash_api_url"), "invalid URL");
    writeFileSync(join(home, ".env"), "OMNISLASH_API=invalid-dotenv-url\n");
    mkdirSync(join(home, "dev"));
    symlinkSync(root, join(home, "dev/omnislash"));
    for (const path of Object.values(providers)) mkdirSync(dirname(path), { recursive: true });
    writeFileSync(settings, "# keep me\n");
    const existing = { path: "~/other" };
    writeFileSync(config, JSON.stringify({ custom: true, entries: [existing] }));
    mkdirSync(join(project, "verify"), { recursive: true });
    const instructions = "Read verify/README.md";
    writeFileSync(join(project, "AGENTS.md"), instructions);
    writeFileSync(join(project, "verify/README.md"), "Run demo checks");
    run("/bin/bash", join(root, "ops/client/install.sh"), bin, rules);
    const result = JSON.parse(run(ob, "project", "rules", "demo", "--json"));
    expect(result.rules).toBe(instructions);
    expect(readFileSync(join(rules, result.project, "verify/README.md"), "utf8")).toBe("Run demo checks");

    function checkLinks() {
      const report = doctor();
      expect(report.antigravity).toMatchObject({ state: "linked", skills, config });
      expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ custom: true, entries: [existing, { path: skills }] });
      expect(readFileSync(settings, "utf8")).toBe("# keep me\n");
      const links = [];
      for (const [key, link] of Object.entries(providers)) {
        expect(report[key]).toMatchObject({ state: "linked", link, skills, conflicts: [], pending: [] });
        for (const name of roles) {
          expect(report[key].names).toContain(name);
          const path = join(link, name);
          const stat = lstatSync(path);
          expect(stat.isSymbolicLink()).toBe(true);
          expect(realpathSync(path)).toBe(join(skills, name));
          expect(readFileSync(join(path, "SKILL.md"), "utf8")).toContain(`name: ${name}\n`);
          links.push([stat.ino, stat.ctimeMs]);
        }
      }
      return links;
    }
    const first = checkLinks();
    expect(checkLinks()).toEqual(first);
    expect(lstatSync(db).isFile()).toBe(true);
    for (const name of ["ob-architect", "ob-muse", "ob-sentinel"]) {
      const path = join(providers.codex, name);
      expect(readFileSync(join(path, "SKILL.md"), "utf8")).toMatch(/^disable-model-invocation: true$/m);
      expect(Bun.YAML.parse(readFileSync(join(path, "agents/openai.yaml"), "utf8")))
        .toMatchObject({ policy: { allow_implicit_invocation: false } });
    }
    const collision = join(providers.codex, "ob-land");
    unlinkSync(collision);
    writeFileSync(collision, "mine");
    expect(doctor().codex).toMatchObject({ state: "conflict", conflicts: ["ob-land"] });
    expect(readFileSync(collision, "utf8")).toBe("mine");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
