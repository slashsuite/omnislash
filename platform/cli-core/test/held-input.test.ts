import { expect, test } from "bun:test";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { freshDb } from "../../../apps/cli/test/helpers.ts";
import { heldInputStory, testId } from "../../../apps/cli/test/held-input-story.ts";
import { checkContent } from "../../../apps/cli/src/sensitive-check.ts";
import { holdExpiry } from "../../../apps/cli/src/held-input.ts";

test("Sensitive input and hold decisions on SQLite", async () => {
  const db = freshDb();
  try {
    await heldInputStory(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});

test("Recognize definite and uncertain formats without treating planning dates as numbers", () => {
  for (const [text, kind] of [
    [testId(), "ID number"],
    ["4111-1111-1111-1111", "payment card"],
    ["GB82 WEST 1234 5698 7654 32 today", "IBAN"],
    ["gb82west12345698765432", "IBAN"],
    ...[
      "account",
      "ACC",
      "acct",
      "a/c",
      "rekening",
      "bankrekening",
      "rekeningnr",
      "rekeningno",
      "bankrekeningnommer",
    ].map((word) => [word + " ".repeat(30) + "1234567", "bank account"] as const),
  ] as const)
    expect(checkContent(text)).toEqual({ verdict: "refuse", kind });
  for (const text of [
    testId("011329555508"),
    testId("010229555508"),
    testId("000229555538"),
    "4111 1111 1111 1112",
    "GB83 WEST 1234 5698 7654 32",
    "123456789",
  ])
    expect(checkContent(text)).toEqual({ verdict: "hold", kind: "long number" });
  for (const text of ["+27 82 123 4567", "082-123-4567"])
    expect(checkContent(text)).toEqual({ verdict: "hold", kind: "phone" });
  expect(checkContent("A12345678")).toEqual({ verdict: "hold", kind: "passport" });
  for (const text of [
    "a12345678",
    "A1234567",
    "08212345",
    "account 123456",
    "AC25 with more work",
    "ac25 with more work",
    "AC14 covers 3 cases in staging",
    "AC71 build runs on staging",
    "AC10 includes all tests",
    "acc" + " ".repeat(31) + "1234567",
    "2026-03-16 12:34:56 2026-03-17",
    "staff@example.org",
  ])
    expect(checkContent(text)).toEqual({ verdict: "pass" });
});

test("Five weekdays use South African local dates even across UTC midnight", () => {
  expect(holdExpiry("2026-03-13T16:00:00+02:00")).toBe("2026-03-20T14:00:00.000Z");
  expect(holdExpiry("2026-03-14T16:00:00+02:00")).toBe("2026-03-20T14:00:00.000Z");
  expect(holdExpiry("2026-03-15T23:00:00Z")).toBe("2026-03-22T23:00:00.000Z");
});

test("Only the hold store and schemas name the hold table", async () => {
  const cwd = new URL("../../../apps/cli/src/", import.meta.url).pathname;
  const hits: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan({ cwd })) {
    if (/heldInput|held_input/.test(await Bun.file(cwd + file).text())) hits.push(file);
  }
  expect(hits.sort()).toEqual(["db/pg/schema.ts", "db/schema.ts", "held-input.ts"]);
});
