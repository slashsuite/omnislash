import { setConfig } from "../../cli/src/config.ts";
import { test, expect } from "bun:test";
import { freshDb } from "../../cli/test/helpers.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { measureStory } from "../../cli/test/measure-definition-story.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";
test("live check follows the current signatures", async () => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    await setConfig(s, "jasper_signin_domain", "example.test");
    await measureStory(s, async (pass) => {
      const [i] = await s.q.select().from(s.t.initiative);
      expect((await loadScoping(s, i!.key, "R1"))?.checks.find((c) => c.id === "check-5")?.pass).toBe(pass);
    });
  } finally {
    db.close();
  }
});
