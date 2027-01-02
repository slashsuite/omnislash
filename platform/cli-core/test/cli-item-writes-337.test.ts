








import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { openDb } from "../../../apps/cli/src/db.ts";
import { freshDbPath, runCli, addProject } from "../../../apps/cli/test/helpers.ts";
import { getItem, getLinks, getTags } from "../../../apps/cli/src/items.ts";

async function withDb<T>(body: (dbPath: string) => Promise<T>): Promise<T> {
  const dbPath = freshDbPath();
  const previousCreate = process.env.OMNISLASH_DB_CREATE;
  process.env.OMNISLASH_DB_CREATE = "1";
  try {
    openDb(dbPath, { create: true }).close();
    await addProject((a) => runCli(dbPath, a), "acme", "--kind", "side");
    await addProject((a) => runCli(dbPath, a), "cue-frontend", "--kind", "side");
    return await body(dbPath);
  } finally {
    if (previousCreate === undefined) delete process.env.OMNISLASH_DB_CREATE;
    else process.env.OMNISLASH_DB_CREATE = previousCreate;
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  }
}

describe("ob 337 pass 4: the item-adjacent writes actually reach the database", () => {
  test("ob tag writes the tags, and ob untag removes them", async () => {
    await withDb(async (dbPath) => {
      const added = await runCli(dbPath, ["add", "port the note/tag/link commands", "--project", "acme", "--kind", "side", "--json"]);
      expect(added.code).toBe(0);
      const id = (JSON.parse(added.out) as { id: string }).id;

      const tagged = await runCli(dbPath, ["tag", id, "migration", "Postgres"]);
      expect(tagged.code).toBe(0);



      const db = openDb(dbPath);
      try {
        expect(await getTags(db, id)).toEqual(["migration", "postgres"]);
      } finally {
        db.close();
      }

      expect((await runCli(dbPath, ["untag", id, "postgres"])).code).toBe(0);
      const after = openDb(dbPath);
      try {
        expect(await getTags(after, id)).toEqual(["migration"]);
      } finally {
        after.close();
      }
    });
  });

  test("ob note appends the stamped note to the body", async () => {
    await withDb(async (dbPath) => {
      const added = await runCli(dbPath, ["add", "gate it twice", "--project", "acme", "--kind", "side", "--json"]);
      const id = (JSON.parse(added.out) as { id: string }).id;

      expect((await runCli(dbPath, ["note", id, "the suite runs twice for anything touching the db"])).code).toBe(0);

      const db = openDb(dbPath);
      try {
        const row = await getItem(db, id);
        expect(row?.body ?? "").toContain("the suite runs twice");


        const hits = db.query<{ item_id: string }, []>(
          `SELECT item_id FROM item_fts WHERE item_fts MATCH 'twice'`,
        ).all();
        expect(hits.map((h) => h.item_id)).toContain(id);
      } finally {
        db.close();
      }
    });
  });

  test("ob link records the relation in both directions", async () => {
    await withDb(async (dbPath) => {
      const a = JSON.parse((await runCli(dbPath, ["add", "the guard", "--project", "acme", "--kind", "side", "--json"])).out).id as string;
      const b = JSON.parse((await runCli(dbPath, ["add", "the cutover", "--project", "acme", "--kind", "side", "--json"])).out).id as string;

      expect((await runCli(dbPath, ["link", a, "blocks", b])).code).toBe(0);

      const db = openDb(dbPath);
      try {
        expect(await getLinks(db, a)).toEqual([{ rel_type: "blocks", other: b, direction: "out" }]);
        expect(await getLinks(db, b)).toEqual([{ rel_type: "blocks", other: a, direction: "in" }]);
      } finally {
        db.close();
      }
    });
  });

  test("ob tag --repo records the project alongside the tags, in one command", async () => {
    await withDb(async (dbPath) => {
      const id = JSON.parse((await runCli(dbPath, ["add", "classify me", "--project", "acme", "--kind", "side", "--json"])).out).id as string;

      expect((await runCli(dbPath, ["tag", id, "chore", "--repo", "cue-frontend", "--kind", "side"])).code).toBe(0);

      const db = openDb(dbPath);
      try {
        const row = await getItem(db, id);
        expect(row?.project_name).toBe("cue-frontend");
        expect(await getTags(db, id)).toEqual(["chore"]);
      } finally {
        db.close();
      }
    });
  });
});
