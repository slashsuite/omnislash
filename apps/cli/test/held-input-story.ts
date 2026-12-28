import { expect } from "bun:test";
import { eq, getTableColumns, like, or } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { AppError } from "../src/errors.ts";
import { listHolds, purgeExpiredHolds, purgeHold, readHold, releaseHold, screenInput } from "../src/held-input.ts";

// Synthetic twelve-digit prefix, with the check digit calculated independently.
export function testId(prefix = "000229555508") {
  const sum = prefix
    .split("")
    .reduce((total, digit, i) => total + (i % 2 ? Number("0246813579"[Number(digit)]) : Number(digit)), 0);
  return prefix + ((10 - (sum % 10)) % 10);
}

type DetailVerdict = { verdict: "pass" } | { verdict: "refuse" } | { verdict: "hold"; holdId: string };

export async function heldInputStory(s: Store) {
  const h = s.t.heldInput;
  const e = s.t.event;
  const io = { by: "officer", roles: ["io"], session: true } as const;
  const deputy = { by: "deputy", roles: ["deputy_io"], session: true } as const;
  const pm = { by: "manager", roles: ["pm"], session: true } as const;
  const token = { ...io, session: false };
  const nobody = { ...io, roles: [] };
  const target = "planning:PRJ-14:F6:resolution";
  const screen = (text: string) => screenInput(s, { text, target, by: pm.by });
  const row = async (id: string) => (await s.q.select().from(h).where(eq(h.id, id)))[0]!;
  async function absent(text: string) {
    for (const table of [h, e]) {
      const columns = Object.values(getTableColumns(table)).filter((c) => c.dataType === "string");
      expect(
        await s.q
          .select()
          .from(table)
          .where(or(...columns.map((c) => like(c, `%${text}%`)))),
      ).toEqual([]);
    }
  }
  for (const text of [
    "PRJ-14 R1 S-9 SR-1 F6 AC10",
    "2026-03-16 16:00 b-0302",
    "322 of 322",
    "threshold >= 95% under 2 seconds",
  ]) {
    expect(await screen(text)).toEqual({ verdict: "pass" });
  }
  for (const text of [
    testId(),
    "4111 1111 1111 1111",
    "GB82 WEST 1234 5698 7654 32",
    "account 62123456789",
    `+27 82 123 4567 and ${testId()}`,
  ]) {
    const result = await screenInput(s, { text, target: text.startsWith("+") ? "incident:detail" : target, by: pm.by });
    if (result.verdict !== "refuse") throw new Error("Expected refusal");
    expect(Object.keys(result).sort()).toEqual(["kind", "verdict"]);
    await absent(text);
  }
  expect(await s.q.select().from(h)).toEqual([]);
  const refused = await s.q.select().from(e).where(eq(e.type, "content.refused"));
  expect(refused).toHaveLength(5);
  for (const event of refused) expect(Object.keys(JSON.parse(event.payload!)).sort()).toEqual(["kind", "target"]);

  async function hold(text: string) {
    const result: DetailVerdict = await screen(text);
    if (result.verdict !== "hold") throw new Error("Expected hold");
    expect(result.holdId).toMatch(/^[\w-]{22}$/);
    expect(await row(result.holdId)).toMatchObject({ body: text, state: "held", target, held_by: pm.by });
    return result.holdId;
  }
  const reference = "8234567891";
  const id = await hold(reference);
  for (const actor of [pm, io, deputy, token]) {
    const list = await listHolds(s, actor);
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("body");
    if (actor.session) expect((await readHold(s, id, actor)).body).toBe(reference);
  }
  await expect(listHolds(s, nobody)).rejects.toThrow(AppError);
  await expect(readHold(s, "missing", io)).rejects.toThrow("Unknown");
  for (const actor of [token, nobody]) await expect(readHold(s, id, actor)).rejects.toThrow(AppError);
  let calls = 0;
  async function apply(text: string, key: string, tx: Store) {
    calls++;
    expect([text, key]).toEqual([reference, target]);
    await tx.q.insert(tx.t.event).values({ ts: new Date().toISOString(), type: "applied" });
  }
  for (const actor of [token, nobody, pm]) {
    await expect(releaseHold(s, id, actor, apply)).rejects.toThrow(AppError);
    await expect(purgeHold(s, id, actor)).rejects.toThrow(AppError);
  }
  expect(calls).toBe(0);
  await expect(
    releaseHold(s, id, io, async (...args) => {
      await apply(...args);
      throw new Error("revision changed");
    }),
  ).rejects.toThrow("revision changed");
  expect(await row(id)).toMatchObject({ state: "held", body: reference, decided_at: null });
  const applications = () => s.q.select().from(e).where(eq(e.type, "applied"));
  expect(await applications()).toHaveLength(0);
  await releaseHold(s, id, deputy, apply);
  await expect(releaseHold(s, id, io, apply)).rejects.toThrow("no longer held");
  await expect(purgeHold(s, id, io)).rejects.toThrow("no longer held");
  expect(await applications()).toHaveLength(1);
  expect(calls).toBe(2);
  expect(await row(id)).toMatchObject({ state: "released", body: null, decided_by: deputy.by });
  await absent(reference);

  const badDate = testId("001329555508");
  const edited = await hold(badDate);
  await s.q.update(h).set({ body: testId() }).where(eq(h.id, edited));
  await expect(releaseHold(s, edited, io, apply)).rejects.toThrow(
    /^Looks like an ID number\. Remove it and save again\.$/,
  );
  expect(await row(edited)).toMatchObject({ state: "held", body: testId() });
  await purgeHold(s, edited, io);
  await absent(testId());
  const passport = "A12345678";
  const manual = await hold(passport);
  await purgeHold(s, manual, deputy);
  expect(await row(manual)).toMatchObject({ state: "purged", body: null, decided_by: deputy.by });
  await absent(passport);

  const phone = "+27 82 123 4567";
  const expiring = await hold(phone);
  const expiry = (await row(expiring)).expires_at;
  expect(await purgeExpiredHolds(s, new Date(Date.parse(expiry) - 1000).toISOString())).toBe(0);
  expect(await purgeExpiredHolds(s, expiry)).toBe(1);
  await absent(phone);
  for (const operation of [readHold, purgeHold, (db: Store, key: string) => releaseHold(db, key, io, apply)]) {
    const key = await hold(phone);
    await s.q.update(h).set({ expires_at: "2000-01-01T00:00:00.000Z" }).where(eq(h.id, key));
    await expect(operation(s, key, io)).rejects.toThrow("no longer held");
    expect(await row(key)).toMatchObject({ state: "purged", body: null, decided_by: "expiry" });
    await absent(phone);
  }
  expect(await s.q.select().from(e).where(eq(e.type, "held_input.expired"))).toHaveLength(4);
  if (s.kind === "postgres") {
    const key = await hold(reference);
    const results = await Promise.allSettled([releaseHold(s, key, io, apply), releaseHold(s, key, deputy, apply)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(AppError);
    expect(calls).toBe(3);
    await absent(reference);
  }
}
