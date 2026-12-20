import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { overlapStory } from "../../../apps/cli/test/overlap-story.ts";

test("Release overlap checks on SQLite", async () => {
  const db = freshDb();
  try {
    await overlapStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
