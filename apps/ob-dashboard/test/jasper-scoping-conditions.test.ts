import { eq } from "../../cli/src/db/orm.ts";
import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { docSet } from "../../cli/src/commands/doc.ts";
import { getItem } from "../../cli/src/items.ts";
import { openRelease } from "../../cli/src/releases.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { linkNotice } from "../../cli/test/scoping-plans-story.ts";
import { at, ceo, key } from "../../cli/test/staff-story.ts";
import { sessionPerson } from "../src/server/jasper/person.ts";
import { writeConditions } from "../src/server/jasper/scoping-conditions.ts";
import { loadScoping, NOT_RECORDED } from "../src/server/jasper/scoping-facts.ts";

test("only a complete current rollout plan passes check 10 and other checks stay unchanged", async () => {
  const store = sqliteStoreFor(freshDb());
  await setConfig(store, "jasper_signin_domain", "example.test");
  const { directory, personId, ownerId, doc } = await preparePackage(store);
  await store.q.update(store.t.item).set({ project_id: "intake" }).where(eq(store.t.item.id, doc));
  const pm = { person: (await sessionPerson(store, directory, "manager@example.test", "example.test"))!, smoke: false };
  const { id } = await openRelease(store, key, { stage: 3 });
  const release = id.split("/")[1]!;
  const read = async (who = personId) => (await loadScoping(store, key, release, who))!;
  const check = (view: Awaited<ReturnType<typeof read>>) => view.checks.find(c => c.id === "check-10")!;
  const others = (view: Awaited<ReturnType<typeof read>>) => view.checks.filter(c => c.id !== "check-10");
  expect((await read()).conditions?.rows).toHaveLength(15);
  await linkNotice(store, id, doc, 9);
  await linkNotice(store, id, doc, 9, "notice", "C-2");
  const baseline = await read();
  expect(check(baseline).gaps).toContain(NOT_RECORDED);
  expect(baseline.conditions?.canEdit).toBe(true);
  const rows = baseline.conditions!.rows;
  expect(rows).toHaveLength(16);
  const data = { initiative: key, release, workspace: "live", expected: 0,
    rows: rows.map((row, n) => n ? row : { ...row, owner: "Lead" }) } as const;
  expect((await writeConditions(store, { ...pm, smoke: true }, data)).error).toContain("PM");
  expect(await writeConditions(store, pm, data)).toEqual({ error: null });
  const partial = await read();
  expect(check(partial).gaps).toContain("0-fixtures needs evidence");
  expect(check(partial).gaps).not.toContain(NOT_RECORDED);
  expect(others(partial)).toEqual(others(baseline));
  const full = { ...data, expected: 1, rows: rows.map(row => ({
    ...row, owner: "Lead", evidence: "Log", passRule: "Reviewed", validity: "One day",
  })) };
  expect(await writeConditions(store, pm, full)).toEqual({ error: null });
  expect((await writeConditions(store, pm, full)).error).toContain("Reload");
  const saved = await read(ownerId);
  expect(saved.conditions?.canEdit).toBe(false);
  expect(check(saved).pass).toBe(true);
  expect(others(saved)).toEqual(others(baseline));
  expect((await loadScoping(store, key, release))?.conditions).toBeUndefined();
  await docSet(store, (await getItem(store, doc))!, { body: "Replacement", expect_version: 9 });
  expect((await read()).conditions?.available).toBe(false);
  for (const claim of ["C-1", "C-2"]) await linkNotice(store, id, doc, 10, "notice", claim);
  const changed = await read();
  expect(check(changed).gaps).toContain(NOT_RECORDED);
  expect(changed.conditions?.rows.at(-1)).toMatchObject({ owner: "", binding: { version: 10 } });
  expect(changed.conditions?.rows[0]?.owner).toBe("Lead");
  expect((await writeConditions(store, pm, { ...full, expected: 2 })).error).toContain("Reload");
  await linkNotice(store, id, doc, 10, "0-fixtures", "C-3");
  expect((await read()).conditions).toMatchObject({ canEdit: false, available: false });
  await store.q.insert(store.t.packRevision).values({ id: crypto.randomUUID(), release_id: id, key: "C-4",
    revision: 1, record: "{", author: ceo, at });
  const broken = await read();
  expect(broken.conditions).toMatchObject({ canEdit: false, available: false });
  expect(check(broken).gaps).toContain(NOT_RECORDED);
  expect(broken.header.initiative).toBe(key);
});
