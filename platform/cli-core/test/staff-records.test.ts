import { test } from "bun:test";
import { cases, staffStory } from "../../../apps/cli/test/staff-records-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

for (const scenario of cases)
  test("Staff records on SQLite - " + scenario, async () => {
    const db = freshDb();
    try {
      await staffStory(sqliteStoreFor(db), scenario);
    } finally {
      db.close();
    }
  });
