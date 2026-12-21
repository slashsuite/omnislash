import { test } from "bun:test";
import { staffStory } from "../../../apps/cli/test/staff-records-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

for (const cancel of [false, true])
  test(
    cancel ? "Cancellation ends staff collection at local midnight" : "Owners enforce staff record rules",
    async () => {
      const db = freshDb();
      try {
        await staffStory(sqliteStoreFor(db), cancel);
      } finally {
        db.close();
      }
    },
  );
