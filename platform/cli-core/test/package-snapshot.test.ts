import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { packageSnapshotStory } from "../../../apps/cli/test/package-snapshot-story.ts";

test("Frozen release packages on SQLite", async () => {
  const db = freshDb();
  try {
    await packageSnapshotStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
