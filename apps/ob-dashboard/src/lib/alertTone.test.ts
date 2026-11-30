import { expect, test } from "bun:test";
import { toneOf } from "./alertTone.ts";

test("each rule's tone: dead ingestion and a failing scheduled job are danger", () => {
  expect([1, 4, 7, 9, 11, 13].map(toneOf)).toEqual(Array(6).fill("danger"));
  expect([2, 3, 6, 8].map(toneOf)).toEqual(Array(4).fill("warn"));
  expect(toneOf(5)).toBe("neutral");
});
