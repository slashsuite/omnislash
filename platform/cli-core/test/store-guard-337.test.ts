





import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../../apps/cli/src/db.ts";
import { resolveStoreKind, STORE_ENV } from "../../../apps/cli/src/db/store-kind.ts";
import { openStore } from "../../../apps/cli/src/db/store.ts";
import {
  isPostgresServable,
  replicaUnderPostgresMessage,
  unusableSqliteHandle,
} from "../../../apps/cli/src/db/servable.ts";

const dirs: string[] = [];

function tempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "ob-337-"));
  dirs.push(dir);
  return join(dir, "omnislash.sqlite");
}

afterEach(() => {


  process.env[STORE_ENV] = "sqlite";
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ob 337 two-live-stores guard", () => {



  test("postgres is the default, so an unset variable refuses the file rather than opening it", () => {
    const before = process.env[STORE_ENV];
    try {
      delete process.env[STORE_ENV];
      expect(resolveStoreKind()).toBe("postgres");
      const path = tempDbPath();
      expect(() => openDb(path, { create: true })).toThrow(/not ported to the store seam/);
      expect(existsSync(path)).toBe(false);
    } finally {
      if (before === undefined) delete process.env[STORE_ENV];
      else process.env[STORE_ENV] = before;
    }
  });

  test("an explicit OMNISLASH_STORE=sqlite still opens the file, and the guard is untouched by it", () => {
    process.env[STORE_ENV] = "sqlite";
    const path = tempDbPath();
    const db = openDb(path, { create: true });
    expect(db).toBeDefined();
    db.close();
  });

  test("openDb REFUSES under OMNISLASH_STORE=postgres, and never creates the file", () => {
    process.env[STORE_ENV] = "postgres";
    const path = tempDbPath();
    expect(() => openDb(path, { create: true })).toThrow(/not ported to the store seam/);


    expect(existsSync(path)).toBe(false);
  });

  test("the refusal names the command and the way back", () => {
    process.env[STORE_ENV] = "postgres";
    const path = tempDbPath();
    let message = "";
    try {
      openDb(path, { create: true, what: "'ob next'" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("'ob next'");
    expect(message).toContain("TWO LIVE STORES");
    expect(message).toContain(`${STORE_ENV}=sqlite`);
    expect(message).toContain(path);
  });

  test("deliberateSqlite is the escape hatch for callers that mean the file itself", () => {
    process.env[STORE_ENV] = "postgres";
    const path = tempDbPath();
    const db = openDb(path, { create: true, deliberateSqlite: true });
    expect(db).toBeDefined();
    db.close();
  });

  test("openStore({ kind: 'sqlite' }) still works while the env says postgres", async () => {


    process.env[STORE_ENV] = "postgres";
    const path = tempDbPath();
    const store = await openStore({ kind: "sqlite", path, create: true });
    expect(store.kind).toBe("sqlite");
    expect(store.sqlite).not.toBeNull();
    await store.close();
  });
});








describe("ob 337 pass 2: which commands are servable from Postgres", () => {
  test("the list is explicit and small, and the commands known NOT to be ported are absent", () => {
    expect(isPostgresServable("next")).toBe(true);
    expect(isPostgresServable("wiki")).toBe(true);
    expect(isPostgresServable("show")).toBe(true);
    expect(isPostgresServable("list")).toBe(true);
    expect(isPostgresServable("config")).toBe(true);
    expect(isPostgresServable("project")).toBe(true);
    expect(isPostgresServable("focus")).toBe(true);
    expect(isPostgresServable("add")).toBe(true);
    expect(isPostgresServable("close")).toBe(true);

    expect(isPostgresServable("note")).toBe(true);
    expect(isPostgresServable("tag")).toBe(true);
    expect(isPostgresServable("untag")).toBe(true);
    expect(isPostgresServable("link")).toBe(true);


    expect(isPostgresServable("search")).toBe(true);
    expect(isPostgresServable("log")).toBe(true);

    expect(isPostgresServable("status")).toBe(true);
    expect(isPostgresServable("report")).toBe(true);
    expect(isPostgresServable("metrics")).toBe(true);


    expect(isPostgresServable("edit")).toBe(true);
    expect(isPostgresServable("rm")).toBe(true);
    expect(isPostgresServable("state")).toBe(true);
    expect(isPostgresServable("triage")).toBe(true);
    expect(isPostgresServable("brief")).toBe(true);
    expect(isPostgresServable("decision")).toBe(true);
    expect(isPostgresServable("learning")).toBe(true);
    expect(isPostgresServable("roadmap")).toBe(true);


    expect(isPostgresServable("issue")).toBe(false);
    expect(isPostgresServable("")).toBe(false);

    for (const cmd of [
      "person",
      "whois",
      "review-miss",
      "audit",
      "cursor",
      "test-user",
      "sync",
    ]) {
      expect(isPostgresServable(cmd), cmd).toBe(true);
    }
  });




  test("the dashboard pair is servable (branch K)", () => {
    expect(isPostgresServable("web")).toBe(true);
    expect(isPostgresServable("alerts")).toBe(true);
  });




  test("pass 6 adds the fleet commands", () => {
    expect(isPostgresServable("daemon")).toBe(true);
    expect(isPostgresServable("jobs")).toBe(true);

    expect(isPostgresServable("backup")).toBe(true);
    expect(isPostgresServable("db")).toBe(true);
  });


  test("pass 3 adds the coordination commands", () => {
    expect(isPostgresServable("lease")).toBe(true);
    expect(isPostgresServable("agent")).toBe(true);
    expect(isPostgresServable("agents")).toBe(true);
  });





  test("pass 5 adds spinoff", () => {
    expect(isPostgresServable("spinoff")).toBe(true);
  });

  test("the openDb refusal now NAMES what is servable, so a human is told the way forward", () => {
    process.env[STORE_ENV] = "postgres";
    const path = tempDbPath();
    let message = "";
    try {
      openDb(path, { what: "'ob spinoff'" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("'ob spinoff'");
    expect(message).toContain("these ARE servable from Postgres today");
    expect(message).toContain("next");
    expect(message).toContain("show");

    expect(message).toContain(`${STORE_ENV}=sqlite`);
    expect(existsSync(path)).toBe(false);
  });

  test("a replica-served read refuses too: the replica is a SQLite copy with no Postgres form", () => {
    const message = replicaUnderPostgresMessage("'ob next'", "ob@10.0.0.30");
    expect(message).toContain("'ob next'");
    expect(message).toContain("ob@10.0.0.30");
    expect(message).toContain("refusing");
    expect(message).toContain(`${STORE_ENV}=sqlite`);
  });

  test("the stand-in handle throws on any use, and says which command reached it", () => {
    const db = unusableSqliteHandle("'ob next'");
    expect(() => (db as unknown as { query: unknown }).query).toThrow(/'ob next'/);
    expect(() => (db as unknown as { exec: unknown }).exec).toThrow(new RegExp(STORE_ENV));
    expect(() => (db as unknown as { prepare: unknown }).prepare).toThrow(/not ported/);
  });

  test("the stand-in handle still closes, because cli.ts closes it in a finally that must not fail", () => {
    const db = unusableSqliteHandle("'ob next'");
    expect(() => db.close()).not.toThrow();
  });

  test("asStore does not mistake the stand-in for a Store", () => {


    const db = unusableSqliteHandle("'ob next'");
    expect("kind" in (db as unknown as Record<string, unknown>)).toBe(false);
  });
});
