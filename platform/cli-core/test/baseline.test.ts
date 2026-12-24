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

test("Live collection requires the current SAST year and can start on election day", async () => {
  const db = freshDb();
  try {
    await baselineStory(sqliteStoreFor(db), "live");
  } finally {
    db.close();
  }
});

test("solo evidence survives off and reassignment", async () => {
  const db = freshDb();
  try {
    await baselineStory(sqliteStoreFor(db), "test", true);
  } finally {
    db.close();
  }
});
