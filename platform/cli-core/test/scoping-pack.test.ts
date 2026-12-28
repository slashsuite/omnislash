import { test } from "bun:test";
import { scopingPackStory } from "../../../apps/cli/test/scoping-pack-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("checks the Scoping pack workflow", async () => {
  const db = freshDb();
  try {
    await scopingPackStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
