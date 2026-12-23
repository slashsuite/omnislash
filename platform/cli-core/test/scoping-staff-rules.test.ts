import { test } from "bun:test";
import { scopingStaffStory } from "../../../apps/cli/test/scoping-staff-rules-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("Scoping staff rules on SQLite", async () => {
  const db = freshDb();
  try {
    await scopingStaffStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
