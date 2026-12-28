import { test } from "bun:test";
import { packStory } from "../../../apps/cli/test/pack-v2-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("checks exact pack revisions", async () => {
  const db = freshDb();
  try {
    await packStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
