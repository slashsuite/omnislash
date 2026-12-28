import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { scopedGateStory } from "../../../apps/cli/test/scoped-gate-story.ts";

test("Scoped gate shows the newest snapshot and returns refused releases to Scoping on SQLite", async () => {
  const db = freshDb();
  try {
    await scopedGateStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
