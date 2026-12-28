import { test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { signGateStory } from "../../../apps/cli/test/sign-gate-story.ts";

test("Scoped gate decisions on SQLite", async () => {
  const db = freshDb();
  try {
    await signGateStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
