import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { steeringStory } from "../../../apps/cli/test/steering-story.ts";

test("Steering decisions on SQLite", async () => {
  const db = freshDb();
  try {
    await steeringStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
