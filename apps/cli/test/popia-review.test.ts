import { expect, test } from "bun:test";
import { openStore } from "../src/db/store.ts";
import type { popiaHistory, popiaItem } from "../src/db/schema.ts";
import { popiaReviewStory, sortPracticeRows } from "./popia-review-story.ts";

test("Release POPIA review on SQLite", async () => {
  const store = await openStore({ kind: "sqlite", path: ":memory:", create: true });
  try {
    await popiaReviewStory(store);
  } finally {
    await store.close?.();
  }
});

const item = {
  initiative: "Practice", release: "R1", pop_id: "POP-1", discovery: 0, applicable: null,
  evidence: "[]", reason: null, recorded_by: null, recorded_at: null, decision: null,
  exception: 0, exception_evidence: "[]", decided_by: null, decided_role: null,
  decided_at: null, reopened_reason: null, revision: 1,
} satisfies typeof popiaItem.$inferSelect;
const event = {
  initiative: item.initiative, release: item.release, pop_id: item.pop_id, action: "record",
  actor: "staff", actor_role: "pm", at: "2026-12-01T00:00:00.000Z", payload: '{"revision":2}',
} satisfies typeof popiaHistory.$inferSelect;

const items = Object.freeze([Object.freeze(item), Object.freeze({ ...item, pop_id: "POP-2" })] as const);
const history = Object.freeze([Object.freeze(event), Object.freeze({ ...event, payload: '{"revision":3}' })] as const);

test.each([
  ["items", true, false],
  ["history", false, true],
  ["both collections", true, true],
] as const)("practice data accepts reordered %s", (_, reverseItems, reverseHistory) => {
  const snapshotItems = Object.freeze(reverseItems ? [...items].reverse() : [...items]);
  const snapshotHistory = Object.freeze(reverseHistory ? [...history].reverse() : [...history]);
  expect([sortPracticeRows(snapshotItems), sortPracticeRows(snapshotHistory)])
    .toEqual([sortPracticeRows(items), sortPracticeRows(history)]);
});

test("practice item comparison detects changed rows and counts", () => {
  const expected = sortPracticeRows(items);
  expect(sortPracticeRows([{ ...item, reason: "" }, items[1]])).not.toEqual(expected);
  expect(sortPracticeRows([...items, item])).not.toEqual(expected);
  expect(sortPracticeRows([item])).not.toEqual(expected);
  expect(sortPracticeRows([item, item])).not.toEqual(expected);
});

test("practice history comparison detects raw payload changes and counts", () => {
  const expected = sortPracticeRows(history);
  expect(sortPracticeRows([{ ...event, payload: '{"revision": 2}' }, history[1]])).not.toEqual(expected);
  expect(sortPracticeRows([...history, event])).not.toEqual(expected);
  expect(sortPracticeRows([event])).not.toEqual(expected);
  expect(sortPracticeRows([event, event])).not.toEqual(expected);
});
