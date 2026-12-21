import { test } from "bun:test";
import { guardStory } from "../../../apps/cli/test/scoping-guard-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("reopens Scoping only after refusal of the latest snapshot", async () => {
  const db = freshDb();
  try {
    await guardStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
