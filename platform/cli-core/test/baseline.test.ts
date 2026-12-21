import { test } from "bun:test";
import { baselineStory } from "../../../apps/cli/test/baseline-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("owners agree a versioned baseline", async () => {
  const db = freshDb();
  try {
    await baselineStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
