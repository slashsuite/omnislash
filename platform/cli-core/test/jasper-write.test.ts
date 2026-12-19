import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { jasperWriteStory } from "../../../apps/cli/test/jasper-write-story.ts";

test("Jasper writes on SQLite", async () => {
  const db = freshDb();
  try {
    await jasperWriteStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});

test("Plan and capability mutations stay behind their write entry points", async () => {
  const cwd = new URL("../../../apps/cli/src/", import.meta.url).pathname;
  const bypasses: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan({ cwd })) {
    const source = await Bun.file(cwd + file).text();
    if (file !== "commands/plan.ts" && /\bplan(Add|Set|Resolve|Reopen)\s*\(/.test(source)) bypasses.push(file);
    if (file !== "capabilities.ts" && /\bcapabilityWrites\s*\[/.test(source)) bypasses.push(file);
  }
  expect(bypasses).toEqual([]);
});
