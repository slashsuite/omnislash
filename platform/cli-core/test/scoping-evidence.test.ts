import { test } from "bun:test";
import { evidenceStory } from "../../../apps/cli/test/scoping-evidence-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("only the active evidence owner can confirm current release inputs", async () => {
  const db = freshDb();
  try {
    await evidenceStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
