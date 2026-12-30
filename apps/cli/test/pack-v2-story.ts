import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { planRead, planSet } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { docSet } from "../src/commands/doc.ts";
import { checkReferenceVersion, createItem, getItem } from "../src/items.ts";
import { showSnapshot } from "../src/package-snapshot.ts";
import { moveRelease } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { packV2, writePackV2, type PackRecord } from "../src/pack-v2.ts";
import { setCompanyRole } from "../src/staff.ts";
import { registerTestProject } from "./helpers.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { at, ceo } from "./staff-story.ts";

export async function packStory(s: Store, observe?: (check: Awaited<ReturnType<typeof packV2>>["check"]) => Promise<void>) {
  const { personId, ownerId, directory, doc, events, freeze, releaseId } = await preparePackage(s);
  const target = { initiative: "PRJ-14", release: "R1", workspace: "live" } as const;
  const read = async () => {
    const pack = await packV2(s, target);
    await observe?.(pack.check);
    return pack;
  };
  const email = "officer@example.test";
  const io = await createSigninSession(s, { google_sub: email, email, name: email, hd: "example.test" }, email);
  await setCompanyRole(s, directory, ceo, "io", email, at);
  const requirement = await planRead(s, target.initiative + ":F1");
  const criterion = await planRead(s, target.initiative + ":AC1");
  const link = ({ id, key, revision }: typeof requirement) => ({ id, key, revision });
  const base: PackRecord = {
    text: "Notify applicants", lawfulGround: "Consent", fields: ["Address"], recipients: ["Dispatch"],
    reviewer: "Dispatch lead", staffRule: "not_applicable",
    evidence: { kind: "plan", requirement: link(requirement), criterion: link(criterion) },
  };
  const document: PackRecord = { ...base, evidence: {
    kind: "document", designated: true, document: doc, version: 9,
    condition: { key: "notice", step: 1, document: doc, version: 9, check: "exists_before_real_access" },
  } };
  const save = (key: string, record = base, expected: string | null = null, who = personId) =>
    writePackV2(s, directory, who, { ...target, key, record, expected, action: "record" });
  const check = (key: string, expected: string, who = io) =>
    writePackV2(s, directory, who, { ...target, key, expected, action: "check" });
  expect((await read()).check.gaps).toHaveLength(2);
  await expect(save("C-1")).rejects.toThrow("unfrozen");
  const original = await showSnapshot(s, (await freeze()).id);
  await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  await refusePlan(s, { directory }, { personId: ownerId }, {
    releaseId, snapshotId: original.id, reason: "Revise evidence",
  });
  const draft = { ...target, key: "C-1", action: "record", expected: null, record: base } as const;
  await expect(writePackV2(s, directory, personId, { ...draft, workspace: "test" })).rejects.toThrow();
  await s.q.update(s.t.initiative).set({ smoke_run_id: "synthetic" });
  await expect(save("C-1")).rejects.toThrow();
  await s.q.update(s.t.initiative).set({ smoke_run_id: null });
  for (const text of ["1234567890", "Plan"]) {
    let calls = 0;
    await expect(writePackV2(s, { async employment() {
      if (++calls === 1) await s.q.update(s.t.initiativeRelease).set({ stage: 4 });
      return "active";
    } }, personId, { ...draft, record: { ...base, text } })).rejects.toThrow("Scoping");
    await s.q.update(s.t.initiativeRelease).set({ stage: 3 });
  }
  await expect(save("C-1", base, null, ownerId)).rejects.toThrow();
  await expect(save("C-1", document)).rejects.toThrow();
  await registerTestProject(s, { name: "outside", kind: "home" });
  const move = (project_id: string | null) => s.q.update(s.t.item).set({ project_id }).where(eq(s.t.item.id, doc));
  await move("intake");
  const control = observeDocument(s, doc);
  await control.store.txn("version control", tx => checkReferenceVersion(tx, doc, 9));
  expect(control.reads.map(r => r.transaction)).toEqual([true, true]);
  expect(control.writes).toHaveLength(1);
  expect(control.history).toHaveLength(1);
  await control.store.q.$count(s.t.event, eq(s.t.event.item_id, doc));
  expect(control.history).toHaveLength(2);
  await move("outside");
  const state = async () => ({
    revisions: await s.q.select().from(s.t.packRevision).orderBy(s.t.packRevision.id),
    reviews: await s.q.select().from(s.t.packReview).orderBy(s.t.packReview.revision_id),
    snapshots: await s.q.select().from(s.t.packageSnapshot).orderBy(s.t.packageSnapshot.id),
  });
  const before = await state();
  if (document.evidence.kind !== "document") throw new Error("Expected document");
  const e = document.evidence;
  for (const id of [doc, requirement.id, "99999"]) {
    const probe = observeDocument(s, id);
    const record = { ...document, evidence: { ...e, document: id, condition: { ...e.condition, document: id } } };
    await expect(writePackV2(probe.store, directory, personId, { ...draft, record })).rejects.toThrow("Incomplete pack links");
    probe.rejected(true);
  }
  expect(await state()).toEqual(before);
  await move("intake");
  await expect(save("C-1", { ...base, reviewer: " " })).rejects.toThrow();
  await expect(save("C-1", { ...base, text: "1234567890" })).rejects.toThrow("held");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(1);
  expect(await events()).toHaveLength(2);
  const keys = [...Array.from({ length: 8 }, (_, i) => "C-" + (i + 1)), "P-1", "P-2"];
  const ids = new Map<string, string>();
  for (const key of keys) {
    const record = ["C-5", "C-6", "C-8"].includes(key) ? document : base;
    ids.set(key, await save(key, { ...record, text: record.text + " " + key }));
    if (key === "C-1") expect((await read()).check.gaps).toContain("Pack needs purposes");
  }
  const unchecked = await state();
  await move("outside");
  const moved = observeDocument(s, doc);
  expect((await packV2(moved.store, target)).facts.claims.filter(c => !c.linksComplete)).toHaveLength(3);
  moved.rejected(false, 3);
  const review = observeDocument(s, doc);
  await expect(writePackV2(review.store, directory, io, {
    ...target, key: "C-5", expected: ids.get("C-5")!, action: "check",
  })).rejects.toThrow("Incomplete pack links");
  review.rejected(true);
  expect(await state()).toEqual(unchecked);
  await move("intake");
  const first = ids.get("C-1")!;
  await expect(check("C-1", first, personId)).rejects.toThrow();
  await expect(check("C-2", first)).rejects.toThrow();
  await expect(check("C-9", first)).rejects.toThrow();
  expect((await read()).check.gaps).toHaveLength(10);
  for (const [key, id] of ids) await check(key, id);
  await expect(check("C-1", first)).rejects.toThrow();
  const done = await read();
  expect(done.check.pass).toBe(true);
  expect(done.facts.conditions).toEqual([{ key: "notice", step: 1 }]);
  expect(JSON.stringify(done.check)).not.toContain("Dispatch");
  expect((await packV2(s, { ...target, release: "R2" })).check.pass).toBe(false);
  const results = await Promise.allSettled(["Lead", "Manager"].map(reviewer =>
    save("C-1", { ...base, reviewer }, first)));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  await expect(check("C-1", first)).rejects.toThrow();
  const changed = await read();
  expect(changed.check.gaps).toEqual(["C-1 needs IO review"]);
  await check("C-1", changed.items.find(i => i.key === "C-1")!.id);
  expect((await read()).check.pass).toBe(true);
  // A temporarily inaccessible document can return with its old condition intact.
  const other = await createItem(s, { type: "reference", title: "Other notice", projectId: "intake" });
  await move("outside");
  const conflictProbe = observeDocument(s, doc);
  const replacement = await writePackV2(conflictProbe.store, directory, personId, {
    ...draft, key: "P-1", expected: ids.get("P-1")!, record: { ...base, evidence: {
      kind: "document", designated: true, document: other, version: 1,
      condition: { key: "notice", step: 2, document: other, version: 1, check: "exists_before_real_access" },
    } },
  });
  conflictProbe.rejected(false, 3);
  await check("P-1", replacement);
  await move("intake");
  const conflict = await read();
  expect(conflict.check.pass).toBe(false);
  expect(conflict.facts.conditions).toEqual([]);
  expect(conflict.facts.claims.filter(c => !c.linksComplete)).toHaveLength(3);
  expect(conflict.facts.purposes.find(p => p.key === "P-1")?.linksComplete).toBe(false);
  await check("P-1", await save("P-1", base, replacement));
  expect((await read()).check.pass).toBe(true);
  await docSet(s, (await getItem(s, doc))!, { body: "Updated notice", expect_version: 9 });
  expect((await read()).facts.claims.filter(c => !c.linksComplete)).toHaveLength(3);
  const stale = observeDocument(s, doc);
  const prior = await state();
  await expect(writePackV2(stale.store, directory, personId, { ...draft, key: "C-5", expected: ids.get("C-5")!,
    record: document })).rejects.toThrow("Incomplete pack links");
  expect(stale.reads.map(r => r.rows)).toEqual([[{ id: doc }], [{ revisions: 9 }]]);
  expect(stale.reads[0]!.transaction).toBe(true);
  expect(stale.reads[0]!.sql.includes("for update")).toBe(s.kind === "postgres");
  expect(await state()).toEqual(prior);
  for (const key of ["C-5", "C-6", "C-8"]) {
    const id = await save(key, { ...document, evidence: { ...e, version: 10, condition: { ...e.condition, version: 10 } } }, ids.get(key)!);
    await check(key, id);
  }
  expect((await read()).check.pass).toBe(true);
  expect((await freeze({ docVersion: 10 })).n).toBe(original.n + 1);
  await expect(save("C-9")).rejects.toThrow("unfrozen");
  expect(await showSnapshot(s, original.id)).toEqual(original);
  await planSet(s, criterion.id, { expect: 1, title: "Changed test" });
  expect((await read()).facts.purposes.every(p => !p.ioChecked)).toBe(true);
  expect(await s.q.select().from(s.t.packReview)).toHaveLength(16);
  expect(await events()).toHaveLength(35);
}

export function observeDocument(store: Store, id: string, beforeRead?: (tx: Store, index: number) => Promise<void>) {
  const reads: { sql: string; params: unknown[]; rows: unknown[]; transaction: boolean }[] = [];
  const writes: string[] = [];
  const history: string[] = [];
  function wrap(s: Store, transaction: boolean): Store {
    const q = Object.create(s.q) as Store["q"];
    // Embedded counts are part of the scoped select. Only a standalone
    // count executes its own thenable.
    q.$count = (table, filters) => {
      const count = s.q.$count(table, filters);
      if (table !== s.t.event) return count;
      return new Proxy(count, {
        get(target, key) {
          if (key !== "then") return Reflect.get(target, key);
          return (...args: Parameters<typeof count.then>) => {
            history.push("standalone event count");
            return target.then(...args);
          };
        },
      });
    };
    q.select = new Proxy(s.q.select, {
      apply(select, _, args) {
        const builder = Reflect.apply(select, s.q, args);
        const from = builder.from.bind(builder);
        builder.from = (table: unknown) => {
          const query = from(table);
          const execute = query.execute.bind(query);
          query.execute = async () => {
            const { sql, params } = query.toSQL();
            if (!params.includes(id)) return execute();
            if (table === s.t.event) history.push(sql);
            if (table !== s.t.item) return execute();
            await beforeRead?.(s, reads.length);
            const rows = await execute();
            reads.push({ sql, params, rows, transaction });
            return rows;
          };
          return query;
        };
        return builder;
      },
    });
    q.update = new Proxy(s.q.update, {
      apply(update, _, args) {
        const builder = Reflect.apply(update, s.q, args);
        const set = builder.set.bind(builder);
        builder.set = (values: unknown) => {
          const query = set(values);
          const execute = query.execute.bind(query);
          query.execute = async () => {
            const { sql, params } = query.toSQL();
            if (args[0] === s.t.item && params.includes(id)) writes.push(sql);
            return execute();
          };
          return query;
        };
        return builder;
      },
    });
    // PostgreSQL supplies a new handle inside each transaction.
    return { ...s, q, txn: (what, body) => s.txn(what, tx => body(wrap(tx, true))) };
  }
  function rejected(lock: boolean, count = 1) {
    expect(reads).toHaveLength(count);
    for (const read of reads) {
      expect(read.rows).toEqual([]);
      expect(read.params.slice(-3)).toEqual([id, "intake", "reference"]);
      expect(read.sql.includes("for update")).toBe(lock && store.kind === "postgres");
      if (lock) expect(read.transaction).toBe(true);
    }
    expect(writes).toEqual([]);
    expect(history).toEqual([]);
  }
  return { store: wrap(store, false), reads, writes, history, rejected };
}
