import { describe, expect, test } from "bun:test";
import { rivalRefNote } from "../../../apps/cli/src/commands/issue.ts";





describe("rivalRefNote (OB-1700)", () => {
  test("a bare number whose OB-<n> is another item earns a note naming both", () => {
    const note = rivalRefNote("1697", "2302");
    expect(note).toContain("internal item id");
    expect(note).toContain("OB-1697");
    expect(note).toContain("2302");
    expect(note).toContain("ob issue landed OB-1697");
  });

  test("no note when OB-<n> is the same item, absent, or the argument is not a bare number", () => {
    expect(rivalRefNote("12", "12")).toBeNull();
    expect(rivalRefNote("12", null)).toBeNull();
    expect(rivalRefNote("OB-12", "2302")).toBeNull();
    expect(rivalRefNote("#12", "2302")).toBeNull();
  });
});
