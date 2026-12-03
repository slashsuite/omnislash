import { describe, expect, it } from "bun:test";
import { checkedAtText } from "./time.ts";

describe("checkedAtText", () => {
  it("is UTC to the minute", () => expect(checkedAtText("2026-11-24T08:30:12.000Z")).toBe("2026-11-24 08:30 UTC"));
  it("shows an unreadable stamp as stored", () => expect(checkedAtText("soon")).toBe("soon"));
});
