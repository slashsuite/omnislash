import { describe, expect, test } from "bun:test";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import type { Ctx } from "../../../apps/cli/src/ctx.ts";
import { cmdWeb, type WebDeps } from "../../../apps/cli/src/commands/web.ts";
import { UsageError } from "../../../apps/cli/src/errors.ts";
import { DEFAULTS, setting } from "../../../apps/cli/src/settings.ts";
import {
  WEB_BIND_DEFAULT,
  WEB_BIND_ENV,
  displayHost,
  isLoopbackBind,
  resolveWebBind,
  teamServerBind,
  webBindFor,
  webServeEnv,
} from "../../../apps/cli/src/web-bind.ts";

// 192: `ob web` binds an address instead of whatever Bun picks. Every test here stays on loopback:
// nothing binds a public interface and nothing reaches the network.

describe("the default bind is loopback (192)", () => {
  test("the resolver with no source at all is 127.0.0.1", () => {
    expect(WEB_BIND_DEFAULT).toBe("127.0.0.1");
    expect(resolveWebBind()).toBe("127.0.0.1");
    expect(resolveWebBind({ flag: undefined, env: undefined, configured: undefined })).toBe("127.0.0.1");
  });

  test("the config default is loopback, so a fresh DB serves nobody but this machine", async () => {
    expect(DEFAULTS.web_bind).toBe("127.0.0.1");
    const db = freshDb();
    const store = sqliteStoreFor(db);
    expect(setting(db, "web_bind")).toBe("127.0.0.1");
    expect(await webBindFor(store)).toEqual({ bind: "127.0.0.1", notice: null });
    expect(isLoopbackBind((await webBindFor(store)).bind)).toBe(true);
  });

  test("a blank flag, env or config row never widens the default", () => {
    expect(resolveWebBind({ flag: "", env: "  ", configured: "" })).toBe("127.0.0.1");
  });
});

describe("a configured bind is honoured (192)", () => {
  test("the web_bind config row is used when nothing overrides it", async () => {
    const db = freshDb();
    const store = sqliteStoreFor(db);
    await setConfig(db, "web_bind", "10.0.0.30");
    expect(await webBindFor(store)).toEqual({ bind: "10.0.0.30", notice: null });
    expect(isLoopbackBind("10.0.0.30")).toBe(false);
  });

  test("--bind beats the env var, which beats the config row", () => {
    expect(resolveWebBind({ flag: "10.0.0.1", env: "10.0.0.2", configured: "10.0.0.3" })).toBe("10.0.0.1");
    expect(resolveWebBind({ env: "10.0.0.2", configured: "10.0.0.3" })).toBe("10.0.0.2");
    expect(resolveWebBind({ configured: "10.0.0.3" })).toBe("10.0.0.3");
  });

  test("the env var is read live, and the flag still outranks it", async () => {
    const db = freshDb();
    const store = sqliteStoreFor(db);
    await setConfig(db, "web_bind", "10.0.0.3");
    const prev = process.env[WEB_BIND_ENV];
    try {
      process.env[WEB_BIND_ENV] = "10.0.0.30";
      expect((await webBindFor(store)).bind).toBe("10.0.0.30");
      expect((await webBindFor(store, "127.0.0.1")).bind).toBe("127.0.0.1");
    } finally {
      if (prev === undefined) delete process.env[WEB_BIND_ENV];
      else process.env[WEB_BIND_ENV] = prev;
    }
  });

  test("a wildcard bind is reported as non-loopback and printed as a dialable host", () => {
    expect(isLoopbackBind("0.0.0.0")).toBe(false);
    expect(isLoopbackBind("::1")).toBe(true);
    expect(isLoopbackBind("localhost")).toBe(true);
    expect(displayHost("0.0.0.0")).toBe("localhost");
    expect(displayHost("10.0.0.30")).toBe("10.0.0.30");
  });

  test("the dashboard child server is handed the same bind through its env", () => {
    expect(webServeEnv("10.0.0.30")).toEqual({ HOST: "10.0.0.30", PORT: "5050" });
    expect(webServeEnv(WEB_BIND_DEFAULT)).toEqual({ HOST: "127.0.0.1", PORT: "5050" });
  });
});

// A team server keeps the dashboard on loopback: it has no auth of its own. Nothing here binds a port.
describe("a team server keeps the dashboard on loopback", () => {
  const TEAM_NOTICE = (what: string) => `team server: ${what} ignored, the dashboard binds 127.0.0.1`;

  test("team_server is off by default", () => {
    expect(DEFAULTS.team_server).toBe("false");
    expect(setting(freshDb(), "team_server")).toBe("false");
  });

  test("a non-loopback --bind is a usage error naming the value", () => {
    expect(() => teamServerBind({ flag: "0.0.0.0" })).toThrow(UsageError);
    expect(() => teamServerBind({ flag: "10.0.0.30", env: "127.0.0.1" })).toThrow(
      "ob web --bind 10.0.0.30: a team server serves the dashboard on 127.0.0.1 only",
    );
  });

  test("a non-loopback env var or web_bind row is replaced by loopback with a notice", () => {
    expect(teamServerBind({ env: "0.0.0.0", configured: "10.0.0.3" })).toEqual({
      bind: "127.0.0.1",
      notice: TEAM_NOTICE(`${WEB_BIND_ENV}=0.0.0.0`),
    });
    expect(teamServerBind({ configured: "10.0.0.3" })).toEqual({ bind: "127.0.0.1", notice: TEAM_NOTICE("the web_bind setting 10.0.0.3") });
  });

  test("a loopback winner passes unchanged, with no notice", () => {
    expect(teamServerBind({})).toEqual({ bind: "127.0.0.1", notice: null });
    expect(teamServerBind({ flag: "::1", env: "0.0.0.0" })).toEqual({ bind: "::1", notice: null });
    expect(teamServerBind({ env: "localhost", configured: "0.0.0.0" })).toEqual({ bind: "localhost", notice: null });
  });

  test("webBindFor applies it from the env var and from the row when team_server is true", async () => {
    const db = freshDb();
    const store = sqliteStoreFor(db);
    await setConfig(db, "team_server", "true");
    await setConfig(db, "web_bind", "10.0.0.3");
    const prev = process.env[WEB_BIND_ENV];
    try {
      delete process.env[WEB_BIND_ENV];
      expect(await webBindFor(store)).toEqual({ bind: "127.0.0.1", notice: TEAM_NOTICE("the web_bind setting 10.0.0.3") });
      process.env[WEB_BIND_ENV] = "0.0.0.0";
      expect(await webBindFor(store)).toEqual({ bind: "127.0.0.1", notice: TEAM_NOTICE(`${WEB_BIND_ENV}=0.0.0.0`) });
    } finally {
      if (prev === undefined) delete process.env[WEB_BIND_ENV];
      else process.env[WEB_BIND_ENV] = prev;
    }
  });

  test("only the exact value true is a team server: 1, TRUE and yes keep a LAN bind", async () => {
    for (const value of ["1", "TRUE", "yes"]) {
      const db = freshDb();
      await setConfig(db, "team_server", value);
      expect(await webBindFor(sqliteStoreFor(db), "0.0.0.0"), value).toEqual({ bind: "0.0.0.0", notice: null });
    }
  });

  test("with team_server false a LAN bind is honoured as before", async () => {
    const db = freshDb();
    const store = sqliteStoreFor(db);
    await setConfig(db, "team_server", "false");
    expect(await webBindFor(store, "0.0.0.0")).toEqual({ bind: "0.0.0.0", notice: null });
  });

  test("ob web --bind 0.0.0.0 on a team server fails with a usage error (exit 2) and spawns nothing", async () => {
    const db = freshDb();
    await setConfig(db, "team_server", "true");
    const ctx = { db, store: sqliteStoreFor(db), dbPath: ":memory:", mode: "text", flags: { bind: "0.0.0.0" }, args: [] } as unknown as Ctx;
    let spawned = 0;
    const deps: WebDeps = {
      spawn: () => {
        spawned++;
        return { exited: Promise.resolve(0), kill() {} };
      },
      onSignal: { on() {}, off() {} },
    };
    const err = await cmdWeb(ctx, deps).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect((err as UsageError).message).toBe("ob web --bind 0.0.0.0: a team server serves the dashboard on 127.0.0.1 only");
    expect(spawned).toBe(0);
  });
});
