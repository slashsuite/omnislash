import { expect, test } from "bun:test";
import { priceUsage, type PricingRequest, type RateEvidence } from "../src/usage-pricing.ts";

const request: PricingRequest = {
  provider: "antigravity", model: "shared", timestampMs: 10,
  uncachedInputTokens: 2, cachedInputTokens: 3, cacheCreationTokens: 4,
  outputTokens: 5, reasoningTokens: 3,
};
const rate: RateEvidence = {
  provider: request.provider, model: request.model, category: "input",
  source: "fixture", version: "a", effectiveFromMs: 10, effectiveUntilMs: 20,
  usdPerMillion: "1",
};

test("bills disjoint counts once at the exact issuer's rates", () => {
  for (const provider of ["antigravity", "claude", "codex"] as const) {
    const row = { ...rate, provider };
    const result = priceUsage({ ...request, provider }, [
      row, { ...row, category: "cacheRead", usdPerMillion: "0.5" },
      { ...row, category: "cacheWrite", usdPerMillion: "2" },
      { ...row, category: "output", usdPerMillion: "3" },
    ]);
    expect(result.categories.input).toEqual({ tokens: 2, evidence: row, status: "known", costUsd: "0.000002" });
    expect(result.categories.cacheRead.costUsd).toBe("0.0000015");
    expect(result.categories.cacheWrite.costUsd).toBe("0.000008");
    expect(result.categories.output.costUsd).toBe("0.000015");
    expect(result.totalUsd).toBe("0.0000265");
    expect(result.knownSubtotalUsd).toBe("0.0000265");
  }
  expect(priceUsage(request, [{ ...rate, provider: "claude" }, { ...rate, model: "shared " }])
    .categories.input.status).toBe("missing-rate");
});

test("intervals are half-open and distinct overlaps stay ambiguous in any order", () => {
  const next = { ...rate, effectiveFromMs: 20, effectiveUntilMs: 30 };
  for (const timestampMs of [9, 10, 19, 20, 30]) {
    const { input } = priceUsage({ ...request, timestampMs }, [next, rate, { ...rate }]).categories;
    expect(input.evidence).toEqual(timestampMs === 20 ? next : timestampMs === 10 || timestampMs === 19 ? rate : null);
  }
  for (const change of [{ source: "other" }, { version: "b" }, { effectiveFromMs: 0 },
    { effectiveUntilMs: 21 }, { usdPerMillion: "2" }, { usdPerMillion: null }]) {
    const rows = [rate, rate, { ...rate, ...change }];
    for (const order of [rows, rows.toReversed()]) {
      expect(priceUsage(request, order).categories.input).toEqual({
        tokens: 2, status: "ambiguous-rate", evidence: null, costUsd: null,
      });
    }
  }
});

test("zero quantity still needs a price and only known costs contribute", () => {
  const unsupported = { ...rate, category: "cacheRead", usdPerMillion: null } as const;
  const result = priceUsage({ ...request, cachedInputTokens: 0, cacheCreationTokens: 0 }, [
    rate, unsupported, { ...rate, category: "output", usdPerMillion: "0.000000" },
  ]);
  expect(result.categories.cacheRead).toEqual({
    tokens: 0, status: "unsupported-rate", costUsd: null, evidence: unsupported,
  });
  expect(result.categories.cacheWrite).toEqual({ tokens: 0, status: "missing-rate", costUsd: null, evidence: null });
  expect(result.categories.output.status).toBe("known");
  expect(result.categories.output.costUsd).toBe("0");
  expect(result.knownSubtotalUsd).toBe("0.000002");
  expect(result.totalUsd).toBeNull();
});

test("missing counts take priority and retain unique evidence", () => {
  const result = priceUsage({ ...request, uncachedInputTokens: null, cachedInputTokens: null,
    cacheCreationTokens: null, outputTokens: null }, [
    rate, { ...rate, category: "cacheRead", usdPerMillion: null },
    { ...rate, category: "output" }, { ...rate, category: "output", version: "b" },
  ]);
  for (const category of Object.values(result.categories)) {
    expect(category).toMatchObject({ tokens: null, status: "missing-count", costUsd: null });
  }
  expect(result.categories.input.evidence).toEqual(rate);
  expect(result.knownSubtotalUsd).toBe("0");
  expect(result.totalUsd).toBeNull();
});

test("retains all twelve decimal places across a large subtotal", () => {
  const result = priceUsage({ ...request, uncachedInputTokens: Number.MAX_SAFE_INTEGER,
    reasoningTokens: null, outputTokens: 1 }, [
    { ...rate, usdPerMillion: "1000000" }, { ...rate, category: "output", usdPerMillion: "0.000001" },
  ]);
  expect(result.categories.input.costUsd).toBe("9007199254740991");
  expect(result.categories.output.costUsd).toBe("0.000000000001");
  expect(result.knownSubtotalUsd).toBe("9007199254740991.000000000001");
});

test("validates even irrelevant evidence and reports only fixed errors", () => {
  for (const bad of [null, [], { provider: "private" }, { model: " " }, { timestampMs: -1 },
    { uncachedInputTokens: 2 ** 53 }, { cachedInputTokens: NaN }, { cacheCreationTokens: 1.1 },
    { outputTokens: undefined }, { reasoningTokens: 6 }, { reasoningTokens: -1 }]) {
    const value = bad && !Array.isArray(bad) ? { ...request, ...bad } : bad;
    expect(() => priceUsage(value as PricingRequest, [])).toThrow(/^Invalid pricing request$/);
  }
  for (const bad of [{ model: "" }, { provider: "private" }, { source: " " }, { version: null },
    { category: "reasoning" }, { effectiveFromMs: -1 }, { effectiveUntilMs: 10 }, { effectiveUntilMs: Infinity },
    ...[1, "", "-1", "1e5", "1.", ".2", "1.1234567", " 1", "private"].map(usdPerMillion => ({ usdPerMillion }))]) {
    const value = { ...rate, model: "other", ...bad };
    expect(() => priceUsage(request, [value as RateEvidence])).toThrow(/^Invalid rate evidence$/);
  }
  for (const bad of [null, {}, [null], [undefined]]) {
    expect(() => priceUsage(request, bad as RateEvidence[])).toThrow(/^Invalid rate evidence$/);
  }
});

test("projects detached JSON data without mutating or forwarding extra fields", () => {
  const row = Object.freeze({ ...rate, secret: 1n });
  const usage = Object.freeze({ ...request, secret: "private" });
  const result = priceUsage(usage, Object.freeze([row]));
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(result.categories.input.evidence).toEqual(rate);
  expect(result.categories.input.evidence).not.toBe(row);
});

test("throwing input accessors cannot disclose their errors", () => {
  const bad = { ...request, ...rate, get provider(): never { throw new Error("private"); } };
  expect(() => priceUsage(bad, [])).toThrow(/^Invalid pricing request$/);
  expect(() => priceUsage(request, [bad])).toThrow(/^Invalid rate evidence$/);
});
