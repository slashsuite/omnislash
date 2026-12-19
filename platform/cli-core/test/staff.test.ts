import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { staffStory } from "../../../apps/cli/test/staff-story.ts";
test("Staff appointments, delegation and revocation on SQLite", async () => {
  const db = freshDb();
  try {
    await staffStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
