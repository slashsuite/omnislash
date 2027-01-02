













import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { spawnBudget } from "../../../apps/cli/test/helpers.ts";
import {
  addLink,
  addTags,
  appendNote,
  createItem,
  getDetail,
  getItem,
  getLinks,
  getTags,
  queryItems,
  setStatus,
  triageCount,
  triageInbox,
} from "../../../apps/cli/src/items.ts";
import { closeItem, setTodayRank, startItem } from "../../../apps/cli/src/workflow.ts";

const PG_BUDGET = spawnBudget(3);

/**
 * One realistic pass over the ported item core. Returns plain JSON-able values, so a mismatch reads as a
 * diff of ids and counts rather than of object identities.
 */
async function exercise(store: Store): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};





  const first = await createItem(store, { type: "task", title: "port the cli", tags: ["migration", "cli"] });
  const second = await createItem(store, { type: "task", title: "gate it", body: "run the suite twice" });
  const third = await createItem(store, { type: "task", title: "untriaged", triage: true });
  const decision = await createItem(store, {
    type: "decision",
    title: "one store at a time",
    decision: { context: "two live stores cannot be fixed forward", choice: "guard the unported paths" },
  });
  out.ids = [first, second, third, decision];



  const many: string[] = [];
  for (let i = 0; i < 10; i++) many.push(await createItem(store, { type: "task", title: `bulk ${i}` }));
  out.bulkIds = many;
  out.idTypes = [...new Set([first, second, third, ...many].map((id) => typeof id))];


  out.openIds = (await queryItems(store, { open: true })).map((i) => i.id);
  out.byType = (await queryItems(store, { type: "decision" })).map((i) => i.title);
  out.byTag = (await queryItems(store, { tag: "migration" })).map((i) => i.id);
  out.byStatus = (await queryItems(store, { status: "open" })).length;




  out.triageCount = await triageCount(store);
  out.triageCountType = typeof (await triageCount(store));
  out.triageIds = (await triageInbox(store)).map((i) => i.id);


  await addTags(store, second, ["gate", "migration"]);
  await addLink(store, first, "blocks", second);
  await appendNote(store, second, "the suite runs twice for anything touching the db");
  const shown = await getItem(store, second);
  out.showTitle = shown?.title;
  out.showStatus = shown?.status;
  out.showBodyHasNote = shown?.body?.includes("runs twice") ?? false;
  out.showTags = await getTags(store, second);
  out.showLinksIn = (await getLinks(store, second)).map((l) => [l.direction, l.rel_type, l.other]);
  out.showLinksOut = (await getLinks(store, first)).map((l) => [l.direction, l.rel_type, l.other]);


  const detail = (await getDetail(store, "decision", decision)) as Record<string, unknown>;
  out.decisionDetailKeys = Object.keys(detail).sort();
  out.decisionDetail = { ...detail, decided_at: typeof detail.decided_at };
  out.missingItem = await getItem(store, "999999");


  await startItem(store, first);
  out.afterStart = (await getItem(store, first))?.status;
  await closeItem(store, first);
  const closed = await getItem(store, first);
  out.afterClose = closed?.status;
  out.closedAtSet = closed?.closed_at !== null;

  await setStatus(store, first, "done", "done");
  out.closedAtStable = (await getItem(store, first))?.closed_at === closed?.closed_at;
  out.openAfterClose = (await queryItems(store, { open: true })).map((i) => i.id);


  out.rankExplicit = await setTodayRank(store, second, 3);
  out.rankAuto = await setTodayRank(store, third);
  out.rankTypes = [typeof out.rankExplicit, typeof out.rankAuto];


  out.rankedOrder = (await queryItems(store, { open: true }))
    .map((i) => [i.id, i.today_rank])
    .filter(([, r]) => r !== null);




  const accepted = await createItem(store, { type: "decision", title: "accepted one", status: "accepted" });
  const superseded = await createItem(store, { type: "decision", title: "superseded one", status: "superseded" });
  out.decidedIds = [accepted, superseded];
  out.openDecisionIds = (await queryItems(store, { open: true, type: "decision" })).map((i) => i.id);
  out.openWithDecisionsIds = (await queryItems(store, { open: true, decisions: true, type: "decision" }))
    .map((i) => i.id)
    .sort((a, b) => Number(a) - Number(b));

  return out;
}

describe("apps/cli's item core agrees across the two engines (337)", () => {
  test(
    "the cutover smoke sequence produces identical results on Postgres and on SQLite",
    async () => {
      const lease = await leaseRealPgDb();
      const dir = mkdtempSync(join(tmpdir(), "ob337-"));
      const previousCreate = process.env.OMNISLASH_DB_CREATE;
      process.env.OMNISLASH_DB_CREATE = "1";
      let pg: Store | undefined;
      let sqlite: Store | undefined;
      try {
        pg = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
        sqlite = await openStore({ kind: "sqlite", path: join(dir, "omnislash.sqlite"), create: true });

        expect(pg.kind).toBe("postgres");
        expect(pg.sqlite).toBeNull();
        expect(sqlite.kind).toBe("sqlite");

        const fromPg = await exercise(pg);
        const fromSqlite = await exercise(sqlite);


        for (const key of Object.keys(fromSqlite)) {
          expect({ [key]: fromPg[key] }).toEqual({ [key]: fromSqlite[key] });
        }


        expect(fromSqlite.ids).toEqual(["1", "2", "3", "4"]);

        expect(fromSqlite.bulkIds).toEqual(["5", "6", "7", "8", "9", "10", "11", "12", "13", "14"]);
        expect(fromSqlite.idTypes).toEqual(["string"]);
        expect(fromSqlite.triageCount).toBe(1);
        expect(fromSqlite.triageCountType).toBe("number");
        expect(fromSqlite.showTags).toEqual(["gate", "migration"]);
        expect(fromSqlite.afterStart).toBe("in_progress");
        expect(fromSqlite.afterClose).toBe("done");
        expect(fromSqlite.closedAtSet).toBe(true);
        expect(fromSqlite.closedAtStable).toBe(true);
        expect(fromSqlite.missingItem).toBeNull();
        expect(fromSqlite.rankExplicit).toBe(3);
        expect(fromSqlite.rankAuto).toBe(4);
        expect(fromSqlite.rankTypes).toEqual(["number", "number"]);

        expect(fromSqlite.decidedIds).toEqual(["15", "16"]);
        expect(fromSqlite.openDecisionIds).toEqual(["4"]);
        expect(fromSqlite.openWithDecisionsIds).toEqual(["4", "15", "16"]);
      } finally {
        await pg?.close();
        await sqlite?.close();
        await lease.release();
        rmSync(dir, { recursive: true, force: true });
        if (previousCreate === undefined) delete process.env.OMNISLASH_DB_CREATE;
        else process.env.OMNISLASH_DB_CREATE = previousCreate;
      }
    },
    PG_BUDGET,
  );
});
