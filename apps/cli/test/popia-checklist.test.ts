import { test } from "bun:test";
import { openStore } from "../src/db/store.ts";
import { popiaStory } from "./popia-story.ts";

test("PRJ-14 R1 POPIA decisions and first use on SQLite", async () => {
  const store = await openStore({ kind: "sqlite", path: ":memory:", create: true });
  try {
    await popiaStory(store);
  } finally {
    await store.close?.();
  }
});
