import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { documentNotice } from "../../cli/src/scoping-pack.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { linkNotice } from "../../cli/test/scoping-plans-story.ts";
import { key } from "../../cli/test/staff-story.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";
import { packMessage, writePack } from "../src/server/jasper/scoping-pack.ts";

test("pack details and failures stay private and smoke sessions cannot check", async () => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    await setConfig(s, "jasper_signin_domain", "example.test");
    const { releaseId, personId, ownerId, doc } = await preparePackage(s);
    await linkNotice(s, releaseId, doc, 9);
    const input = { initiative: key, release: "R1", workspace: "live", key: "C-1", action: "check", expected: "old" } as const;
    for (const session of [null, { person: { personId, staff: true }, smoke: true }])
      expect((await writePack(s, session, input)).error).toContain("Sign in");
    const unknown = await writePack(s, { person: { personId, staff: true }, smoke: false }, { ...input, release: "R99" });
    expect(unknown.error).toBe("Check the pack item and reload Scoping.");
    const read = (id: number) => loadScoping(s, key, "R1", id);
    const other = await read(ownerId);
    expect(other).not.toHaveProperty("pack");
    expect(JSON.stringify(other)).not.toContain("Notify applicants");
    const pack = (await read(personId))?.pack;
    expect(JSON.stringify(pack)).toContain("Notify applicants");
    expect(JSON.stringify(pack)).not.toContain("@example.test");
    await s.q.update(s.t.packRevision).set({ record: "{" });
    expect((await read(personId))?.pack).toEqual({ available: false });
    expect(await read(ownerId)).not.toHaveProperty("pack");
  } finally {
    db.close();
  }
});

test("writer failures have fixed messages and screening details stay private", () => {
  for (const [message, part] of [
    ["Invalid pack target", "Check the pack item"], ["Invalid pack fields", "2000"],
    ["Requires active unfrozen Scoping", "workspace"], ["Active staff required", "Sign in"],
    ["Stale pack revision", "This item changed"], ["Requires independent unchecked revision", "another person"],
    ["Routed IO required", "deputy IO"], ["Assigned PM required", "assigned PM"],
    ["Write owner required", "assigned PM"], ["Decision role required", "deputy IO"],
    ["not an active staff member", "Sign in"], ["Invalid sequence", "next item"],
    ["Duplicate revision", "Change a field"], ["Conflicting step condition", "conflicting"],
    ["Incomplete pack links", "The linked requirement or test changed. Reload Scoping and choose it again."],
    [documentNotice, documentNotice], ["held for private review", "Nothing was saved"], ["Looks like private", "Remove sensitive"],
  ] as const) {
    expect(packMessage(message)).toContain(part);
    expect(packMessage(message)).not.toContain("private");
  }
});
