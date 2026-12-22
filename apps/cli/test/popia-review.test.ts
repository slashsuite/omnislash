import { test } from "bun:test";
import { openStore } from "../src/db/store.ts";
import { popiaReviewStory } from "./popia-review-story.ts";

test("Release POPIA review on SQLite", async () => {
  const store = await openStore({ kind: "sqlite", path: ":memory:", create: true });
  try {
    await popiaReviewStory(store);
  } finally {
    await store.close?.();
  }
});
