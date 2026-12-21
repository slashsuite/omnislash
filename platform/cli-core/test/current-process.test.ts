import { test } from "bun:test";
import { processStory } from "../../../apps/cli/test/current-process-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("owners validate current evidence independently", async () => {
  const db = freshDb();
  try {
    await processStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
