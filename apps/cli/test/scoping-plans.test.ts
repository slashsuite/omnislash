import { scopingPlansStory } from "./scoping-plans-story.ts";
import { test } from "bun:test";
import { sqliteStoreFor } from "../src/db/store.ts";
import { freshDb } from "./helpers.ts";

test("Scoping checks the latest plans and appointed owner on SQLite", async () => {
  const db = freshDb();
  try {
    await scopingPlansStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
