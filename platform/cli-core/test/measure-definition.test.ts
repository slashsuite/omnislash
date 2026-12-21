import { test } from "bun:test";
import { measureStory } from "../../../apps/cli/test/measure-definition-story.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";

test("owners sign the current measure definition", async () => {
  const db = freshDb();
  try {
    await measureStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
