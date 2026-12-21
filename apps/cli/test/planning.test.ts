import { scopingStory } from "./scoping-plan-story.ts";
import { test } from "bun:test";
import { sqliteStoreFor } from "../src/db/store.ts";
import { freshDb } from "./helpers.ts";
import { planningStory } from "./planning-story.ts";

test("initiative planning on SQLite", async () => {
  const db = freshDb();
  try {
    await planningStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});
test("signed scoping on SQLite", async () => {
  const db = freshDb();
  try { await scopingStory(sqliteStoreFor(db)); } finally { db.close(); }
});
