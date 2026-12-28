import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { jasperWriteStory } from "../../../apps/cli/test/jasper-write-story.ts";

test("Jasper writes on SQLite", async () => {
  const db = freshDb();
  try {
    await jasperWriteStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
