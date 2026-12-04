import { describe, expect, test } from "bun:test";
import {
  defaultReviewReaders,
  fallbackOf,
  parseReviewReaders,
  readersForComplexity,
  withFallback,
  withReader,
  withoutReader,
  ReviewReadersError,
} from "../../../apps/cli/src/review-readers.ts";

// The fallback a reader runs when it is unavailable is a setting (per reader), not a constant: the default is
// no fallback (readers are Opus only, OS-256), and the dashboard or `ob review readers fallback` sets or clears it.
/** The defaults with neon added: since OS-299 the defaults name opus alone. */
const withNeon = () => withReader(defaultReviewReaders(), "neon", "antigravity:gemini-4-neon");

describe("configurable review fallbacks", () => {
  test("OS-256: the default gives no reader a fallback, so neon never stands in for opus", () => {
    const v = defaultReviewReaders();
    expect(Object.keys(v.readers)).toEqual(["opus"]);
    expect(fallbackOf(v, "opus")).toBeNull();
    expect(readersForComplexity(v, 5).find((r) => r.leg === "opus")!.fallback).toBeNull();
  });

  test("a fallback is set, changed and cleared, and changing a model keeps it", () => {
    let v = withFallback(withNeon(), "neon", "opus");
    expect(fallbackOf(v, "neon")).toBe("opus");
    v = withReader(v, "neon", "antigravity:gemini-4-neon-2");
    expect(fallbackOf(v, "neon")).toBe("opus");
    v = withFallback(v, "neon", null);
    expect(fallbackOf(v, "neon")).toBeNull();
  });

  test("a fallback must name another reader that exists", () => {
    expect(() => withFallback(defaultReviewReaders(), "opus", "opus")).toThrow(/cannot fall back to itself/);
    expect(() => withFallback(defaultReviewReaders(), "opus", "qwen")).toThrow(/is not a reader/);
    expect(() => withFallback(withNeon(), "ghost", "neon")).toThrow(ReviewReadersError);
  });

  test("the stored setting carries the fallback and refuses one that names no reader", () => {
    const ok = parseReviewReaders(
      JSON.stringify({
        readers: { neon: { model: "antigravity:gemini-4-neon", fallback: "opus" }, opus: { model: "claude-opus-5-5" } },
        tiers: [{ from: 1, to: 10, legs: ["neon", "opus"] }],
      }),
    );
    expect(fallbackOf(ok, "neon")).toBe("opus");
    expect(() =>
      parseReviewReaders(
        JSON.stringify({
          readers: { opus: { model: "claude-opus-5-5", fallback: "neon" } },
          tiers: [{ from: 1, to: 10, legs: ["opus"] }],
        }),
      ),
    ).toThrow(/falls back to 'neon', which is not a reader/);
  });

  test("removing a reader clears any fallback that named it", () => {
    const v = withoutReader(withFallback(withReader(withNeon(), "flash", "antigravity:gemini-4-flash"), "neon", "flash"), "flash");
    expect(fallbackOf(v, "neon")).toBeNull();
  });

  test("opus falls back only to a Claude model, bare or on the claude or claudeAgent provider", () => {
    for (const model of ["claude-sonnet-5-5", "claude:claude-sonnet-5-5", "claudeAgent:claude-sonnet-5-5"]) {
      const v = withFallback(withReader(defaultReviewReaders(), "sonnet", model), "opus", "sonnet");
      expect(fallbackOf(v, "opus")).toBe("sonnet");
    }
    for (const model of ["antigravity:gemini-4-neon", "codex:gpt-6", "gemini-claude-5", "claudeAgent:gpt-6"]) {
      const v = withReader(defaultReviewReaders(), "other", model);
      expect(() => withFallback(v, "opus", "other")).toThrow(
        `reader 'opus' cannot fall back to 'other': its model '${model}' is not a Claude model (claude-*, claude:claude-* or claudeAgent:claude-*)`,
      );
    }
  });

  test("the opus rule holds on a stored setting and when the fallback reader's model changes", () => {
    expect(() =>
      parseReviewReaders(
        JSON.stringify({
          readers: { neon: { model: "antigravity:gemini-4-neon" }, opus: { model: "claude-opus-5-5", fallback: "neon" } },
          tiers: [{ from: 1, to: 10, legs: ["neon", "opus"] }],
        }),
      ),
    ).toThrow(/reader 'opus' cannot fall back to 'neon': its model 'antigravity:gemini-4-neon' is not a Claude model/);
    const v = withFallback(withReader(defaultReviewReaders(), "sonnet", "claude-sonnet-5-5"), "opus", "sonnet");
    expect(() => withReader(v, "sonnet", "antigravity:gemini-4-neon")).toThrow(/reader 'opus' cannot fall back to 'sonnet'/);
    // Another reader may still fall back across providers.
    expect(fallbackOf(withFallback(withNeon(), "neon", "opus"), "neon")).toBe("opus");
  });
});
