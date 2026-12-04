// OS-290: command plugins. Each test points OB_PLUGINS_FILE at a temp plugins.json listing fixture plugins
// (test/fixtures/plugins/) and drives run() the way a user does.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiRequest } from "../src/api/client.ts";
import { HELP, type RunDeps } from "../src/cli.ts";
import { setConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { commandPluginsPath, movedCommandHint } from "../src/command-plugins.ts";
import { ACCESS_CLIENT_ID_ENV, ACCESS_CLIENT_SECRET_ENV } from "../src/api/config.ts";
import { migratedDbPath, runCli } from "./helpers.ts";

const FIXTURES = join(import.meta.dir, "fixtures", "plugins");
const fixture = (name: string) => join(FIXTURES, `${name}.ts`);
/** The separator renderCommandHelp puts between a command and its summary. */
const DASH = "\u2014";

const prevFile = process.env.OB_PLUGINS_FILE;
afterEach(() => {
  if (prevFile === undefined) delete process.env.OB_PLUGINS_FILE;
  else process.env.OB_PLUGINS_FILE = prevFile;
});

/** Point ob at a plugins.json with this content (a list of paths, or raw text). */
function usePlugins(content: string[] | string): string {
  const file = join(mkdtempSync(join(tmpdir(), "ob-plugins-")), "plugins.json");
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify({ plugins: content }));
  process.env.OB_PLUGINS_FILE = file;
  return file;
}

describe("plugins.json location", () => {
  test("OB_PLUGINS_FILE wins, then XDG_CONFIG_HOME, then ~/.config", () => {
    expect(commandPluginsPath({ OB_PLUGINS_FILE: "/x/p.json", XDG_CONFIG_HOME: "/xdg" })).toBe("/x/p.json");
    expect(commandPluginsPath({ XDG_CONFIG_HOME: "/xdg", HOME: "/h" })).toBe("/xdg/ob/plugins.json");
    expect(commandPluginsPath({ HOME: "/h" })).toBe("/h/.config/ob/plugins.json");
  });
});

describe("a command that moved to a plugin", () => {
  const env = { OB_PLUGINS_FILE: "/x/plugins.json" };
  const REPO = join(import.meta.dir, "..", "..", "..");

  test("from a checkout, the hint names the plugin file in that checkout", () => {
    expect(movedCommandHint("slack", env)).toBe(
      `ob: slack is a command plugin now; add ${join(REPO, "apps/cli/command-plugins/slack/plugin.ts")} to /x/plugins.json to use it`,
    );
    expect(movedCommandHint("list", env)).toBeNull();
  });

  test("from a compiled binary, the hint names no path on disk", () => {
    for (const dir of ["/$bunfs/root", join(tmpdir(), "ob-no-such-dir", "apps", "cli", "src")]) {
      const hint = movedCommandHint("gmail", env, dir)!;
      expect(hint).toBe(
        "ob: gmail is a command plugin now; add its plugin (apps/cli/command-plugins/google/plugin.ts in an OmniSlash checkout) to /x/plugins.json to use it",
      );
      expect(hint).not.toContain(dir);
      expect(hint).not.toContain("$bunfs");
    }
  });
});

describe("a plugin command runs like a core one", () => {
  test("its own flag, a working ctx, and exit 0", async () => {
    usePlugins([fixture("hello")]);
    const r = await runCli(migratedDbPath(), ["greet", "world", "--greeting", "hi", "--touch-db"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("db:1");
    expect(r.out).toContain("hi, world (mode human)");
  });

  test("a short plugin flag and a shared core flag parse", async () => {
    usePlugins([fixture("hello")]);
    const r = await runCli(migratedDbPath(), ["greet", "you", "-g", "yo", "-q"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("yo, you (mode quiet)");
  });

  test("a thrown run error is exit 1, a usage error exit 2", async () => {
    usePlugins([fixture("hello")]);
    const boom = await runCli(migratedDbPath(), ["greet", "--boom"]);
    expect(boom.code).toBe(1);
    expect(boom.err).toContain("error: greet went boom");
    const misuse = await runCli(migratedDbPath(), ["greet", "--misuse"]);
    expect(misuse.code).toBe(2);
    expect(misuse.err).toContain("error: greet needs someone to greet");
  });

  test("a flag the plugin did not declare is a usage error, exit 2", async () => {
    usePlugins([fixture("hello")]);
    const r = await runCli(migratedDbPath(), ["greet", "--nope"]);
    expect(r.code).toBe(2);
  });
});

describe("help", () => {
  test("ob --help shows the Plugin group after the core help", async () => {
    usePlugins([fixture("hello")]);
    const r = await runCli(migratedDbPath(), ["--help"]);
    expect(r.code).toBe(0);
    expect(r.out.startsWith(HELP)).toBe(true);
    expect(r.out).toMatch(/\nPlugin: hello\n {2}greet\s+Greet someone from a command plugin/);
  });

  test("ob help <cmd> and ob <cmd> --help render the plugin's own help", async () => {
    usePlugins([fixture("hello")]);
    for (const args of [["help", "greet"], ["greet", "--help"]]) {
      const r = await runCli(migratedDbPath(), args);
      expect(r.code).toBe(0);
      expect(r.out).toContain(`ob greet ${DASH} Greet someone from a command plugin`);
      expect(r.out).toContain("--greeting <word>");
      expect(r.out).toContain("ob greet world --greeting hi");
      expect(r.out).not.toContain("Plugin: hello");
    }
  });

  test("no plugins.json: help is the core help, with no warning", async () => {
    process.env.OB_PLUGINS_FILE = join(mkdtempSync(join(tmpdir(), "ob-plugins-")), "absent.json");
    const r = await runCli(migratedDbPath(), ["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${HELP}\n`);
    expect(r.err).toBe("");
  });

  test("a broken plugins.json still prints core help, exit 0, with a warning naming the file", async () => {
    const file = usePlugins("{ not json");
    const r = await runCli(migratedDbPath(), ["help"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${HELP}\n`);
    expect(r.err).toContain(`warning: command plugins file ${file} is not valid JSON`);
  });
});

describe("conflicts and failures warn and skip", () => {
  const all = () => [
    fixture("hello"),
    fixture("clashes"),
    fixture("bad-flag-type"),
    fixture("throws"),
    fixture("no-default"),
    fixture("api-v2"),
  ];

  test("each problem is one warning naming its plugin, and the good commands still load", async () => {
    usePlugins(all());
    const r = await runCli(migratedDbPath(), ["--help"]);
    expect(r.code).toBe(0);
    const warn = (path: string, text: string) =>
      expect(r.err).toContain(`warning: command plugin ${fixture(path)}: ${text}`);
    warn("clashes", "command 'list' skipped: it is a core command or help topic");
    warn("clashes", "command 'environment' skipped: it is a core command or help topic");
    warn("clashes", "command 'twin-letters' skipped: flag --right wants -z, which is already --left");
    warn("clashes", `command 'greet' skipped: plugin ${fixture("hello")} already provides it`);
    warn("clashes", "command 'json-clash' skipped: flag --json (string) clashes with the existing --json (boolean)");
    warn("clashes", "command 'letter-clash' skipped: flag --quick wants -q, which is already --quiet");
    warn("bad-flag-type", "command 'weigh' skipped: flag --grams has no type");
    warn("throws", "failed to import (this plugin is broken on purpose); skipped");
    warn("no-default", "has no default export; skipped");
    warn("api-v2", "apiVersion 2 is not supported (this ob loads 1); skipped");
    expect(r.out).toContain("Plugin: hello");
    expect(r.out).toMatch(/Plugin: clashes\n {2}wave\s+Wave from the clashes plugin\n?$/);
    expect(r.out).not.toContain("json-clash");
    expect(r.out).not.toContain("Plugin: future");
  });

  test("the first plugin keeps a shared name; a skipped command is unknown, exit 2", async () => {
    usePlugins(all());
    const greet = await runCli(migratedDbPath(), ["greet", "x"]);
    expect(greet.code).toBe(0);
    expect(greet.out).toContain("hello, x");
    expect(greet.out).not.toContain("second greet");
    for (const cmd of ["weigh", "future", "json-clash"]) {
      const r = await runCli(migratedDbPath(), [cmd]);
      expect(r.code).toBe(2);
      expect(r.err).toContain(`error: unknown command '${cmd}'`);
    }
  });

  test("core wins: a core command runs as core, exit 0, with no warning", async () => {
    usePlugins(all());
    const r = await runCli(migratedDbPath(), ["list", "--json"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("plugin list ran");
    expect(r.err).toBe("");
  });

  test("a plugin cannot take over ob help environment", async () => {
    usePlugins(all());
    const r = await runCli(migratedDbPath(), ["help", "environment"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("OB_PLUGINS_FILE");
    expect(r.out).not.toContain("Shadow ob help environment");
  });

  test("an unknown command with plugins configured is still exit 2", async () => {
    usePlugins([fixture("hello")]);
    const r = await runCli(migratedDbPath(), ["definitely-not-a-command"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("error: unknown command 'definitely-not-a-command'");
  });
});

describe("loading is lazy", () => {
  test("a core command imports no plugin; help does", async () => {
    const marker = globalThis as Record<string, unknown>;
    usePlugins([fixture("side-effect")]);
    const core = await runCli(migratedDbPath(), ["--db", migratedDbPath(), "list", "--json"]);
    expect(core.code).toBe(0);
    expect(marker.__obCommandPluginImported).toBeUndefined();
    const help = await runCli(migratedDbPath(), ["--help"]);
    expect(help.code).toBe(0);
    expect(marker.__obCommandPluginImported).toBe(true);
  });

  test("a core command never reads plugins.json, so a broken one says nothing", async () => {
    usePlugins("{ not json");
    const r = await runCli(migratedDbPath(), ["list", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
  });
});

describe("a remote_host client", () => {
  test("a plugin command runs here, is never dispatched, and the local file refuses by name", async () => {
    usePlugins([fixture("hello")]);
    const dbPath = migratedDbPath();
    const db = openDb(dbPath);
    await setConfig(db, "remote_host", "ob@10.0.0.20");
    db.close();
    const dispatched: string[][] = [];
    const exec = {
      stream: (_host: string, argv: string[]) => {
        dispatched.push(argv);
        return { code: 0, connectionFailed: false };
      },
    } as unknown as NonNullable<RunDeps["exec"]>;
    const ok = await runCli(dbPath, ["greet", "client"], { exec });
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("hello, client (mode human)");
    const touch = await runCli(dbPath, ["greet", "--touch-db"], { exec });
    expect(touch.code).toBe(1);
    expect(touch.err).toContain("greet");
    expect(dispatched).toEqual([]);
  });
});

describe("API mode", () => {
  test("a plugin command runs here, the transport sees no request, and the store refuses by name", async () => {
    usePlugins([fixture("hello")]);
    const requests: ApiRequest[] = [];
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async (req: ApiRequest) => {
        requests.push(req);
        throw new Error("the fake transport was called");
      },
    };
    const ok = await runCli(migratedDbPath(), ["greet", "api", "--greeting", "hey"], { api });
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("hey, api (mode human)");
    const usage = await runCli(migratedDbPath(), ["greet", "--misuse"], { api });
    expect(usage.code).toBe(2);
    const db = await runCli(migratedDbPath(), ["greet", "--touch-db"], { api });
    expect(db.code).toBe(1);
    expect(db.err).toContain("greet");
    expect(requests).toEqual([]);
  });
});

describe("API mode with an apiHandler", () => {
  test("the plugin gets a real API client: its call reaches the server and the answer comes back", async () => {
    usePlugins([join(FIXTURES, "api-echo", "plugin.ts")]);
    const requests: ApiRequest[] = [];
    const answer = { messages: [] };
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async (req: ApiRequest) => {
        requests.push(req);
        return { status: 200, body: JSON.stringify(answer) };
      },
    };
    const r = await runCli(migratedDbPath(), ["echo-api"], { api });
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`echo-api api ${JSON.stringify(answer)}`);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url.endsWith("/slack/unread?limit=1")).toBe(true);
  });
});

describe("--json with an apiHandler", () => {
  test("a plugin apiHandler that writes nothing under --json is refused like a core API handler", async () => {
    usePlugins([join(FIXTURES, "api-echo", "plugin.ts")]);
    const api = {
      base: "https://ob.invalid",
      token: "test-token",
      transport: async () => {
        throw new Error("the fake transport was called");
      },
    };
    const silent = await runCli(migratedDbPath(), ["echo-silent", "--json"], { api });
    expect(silent.code).toBe(1);
    expect(silent.err).toContain("error: 'echo-silent' produced no --json output");
    // Without --json, printing nothing is fine.
    const human = await runCli(migratedDbPath(), ["echo-silent"], { api });
    expect(human.code).toBe(0);
    expect(human.err).toBe("");
  });
});

describe("a plugins.json entry that names its own API base", () => {
  const ECHO = join(FIXTURES, "api-echo", "plugin.ts");
  const BASE = "https://ob.invalid";
  const OTHER = "https://other.invalid";

  function twoServers() {
    const requests: ApiRequest[] = [];
    const api = {
      base: BASE,
      token: "test-token",
      transport: async (req: ApiRequest) => {
        requests.push(req);
        return { status: 200, body: JSON.stringify({ messages: [] }) };
      },
    };
    return { requests, api };
  }

  test("its commands reach that base with the bearer token; a plain entry and core commands stay on the one base", async () => {
    const saved = [process.env[ACCESS_CLIENT_ID_ENV], process.env[ACCESS_CLIENT_SECRET_ENV]];
    process.env[ACCESS_CLIENT_ID_ENV] = "access-id";
    process.env[ACCESS_CLIENT_SECRET_ENV] = "access-secret";
    try {
      usePlugins(JSON.stringify({ plugins: [{ path: ECHO, api: `${OTHER}/` }] }));
      const s = twoServers();
      const r = await runCli(migratedDbPath(), ["echo-api"], { api: s.api });
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(s.requests).toHaveLength(1);
      expect(s.requests[0]!.url.startsWith(`${OTHER}/`)).toBe(true);
      expect(s.requests[0]!.headers.authorization).toBe("Bearer test-token");
      // The machine-wide Access pair is for the one base, never another host.
      expect(s.requests[0]!.headers["CF-Access-Client-Secret"]).toBeUndefined();

      // A core command in the same run still goes to the one base, with the pair.
      const core = twoServers();
      // (the fake answer is not a list, so only where the request went is checked)
      await runCli(migratedDbPath(), ["list", "--json"], { api: core.api });
      expect(core.requests.length).toBeGreaterThan(0);
      expect(core.requests.every((q) => q.url.startsWith(`${BASE}/`))).toBe(true);
      expect(core.requests[0]!.headers["CF-Access-Client-Secret"]).toBe("access-secret");
    } finally {
      const [id, secret] = saved;
      if (id === undefined) delete process.env[ACCESS_CLIENT_ID_ENV];
      else process.env[ACCESS_CLIENT_ID_ENV] = id;
      if (secret === undefined) delete process.env[ACCESS_CLIENT_SECRET_ENV];
      else process.env[ACCESS_CLIENT_SECRET_ENV] = secret;
    }

    // The same plugin listed as a plain path goes to the one base.
    usePlugins([ECHO]);
    const plain = twoServers();
    expect((await runCli(migratedDbPath(), ["echo-api"], { api: plain.api })).code).toBe(0);
    expect(plain.requests.map((q) => q.url.startsWith(`${BASE}/`))).toEqual([true]);
  });

  test("an entry with a malformed api warns by its index and only that plugin is skipped", async () => {
    const file = usePlugins(
      JSON.stringify({ plugins: [{ path: fixture("hello"), api: "not a url" }, ECHO, { path: fixture("hello"), api: 5 }, 7] }),
    );
    const s = twoServers();
    const r = await runCli(migratedDbPath(), ["echo-api"], { api: s.api });
    expect(r.code).toBe(0);
    expect(r.err).toContain(`warning: command plugins file ${file}: plugins[0] its api is not a url: 'not a url'; skipped`);
    expect(r.err).toContain(`warning: command plugins file ${file}: plugins[2] has an api that is not a string; skipped`);
    expect(r.err).toContain(`warning: command plugins file ${file}: plugins[3] needs a path string`);
    expect(s.requests.map((q) => q.url.startsWith(`${BASE}/`))).toEqual([true]);
    const greet = await runCli(migratedDbPath(), ["greet"], { api: twoServers().api });
    expect(greet.code).not.toBe(0);
    expect(greet.err).toContain("unknown command");
  });
});
