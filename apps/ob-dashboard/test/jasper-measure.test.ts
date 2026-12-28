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
    let checkedOutage = false;
    await measureStory(s, async (pass) => {
      const [i] = await s.q.select().from(s.t.initiative);
      const check = async () => (await loadScoping(s, i!.key, "R1"))?.checks.find((c) => c.id === "check-5")?.pass;
      expect(await check()).toBe(pass);
      if (pass && !checkedOutage) {
        // Configured reader without a subject means employment cannot be verified.
        const at = new Date().toISOString();
        await s.q.insert(s.t.secret).values({
          name: "jasper-directory-key", ciphertext: "", iv: "", auth_tag: "", created_at: at, updated_at: at,
        });
        expect(await check()).toBe(false);
        await s.q.delete(s.t.secret);
        expect(await check()).toBe(true);
        checkedOutage = true;
      }
    });
    expect(checkedOutage).toBe(true);
  } finally {
    db.close();
  }
});
