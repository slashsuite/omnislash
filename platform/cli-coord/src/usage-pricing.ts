type Provider = "codex" | "antigravity" | "claude";
type Category = "input" | "cacheRead" | "cacheWrite" | "output";

export interface PricingRequest {
  provider: Provider;
  model: string;
  timestampMs: number;
  uncachedInputTokens: number | null;
  cachedInputTokens: number | null;
  cacheCreationTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
}

export interface RateEvidence {
  provider: Provider;
  model: string;
  category: Category;
  source: string;
  version: string;
  effectiveFromMs: number;
  effectiveUntilMs: number;
  /** Supply null for unresolved tiers or cache durations. */
  usdPerMillion: string | null;
}

interface CategoryPrice {
  tokens: number | null;
  evidence: RateEvidence | null;
  costUsd: string | null;
  status: "known" | "missing-rate" | "ambiguous-rate" | "unsupported-rate" | "missing-count";
}

function integer(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonblank(value: string) {
  return typeof value === "string" && value.trim().length > 0;
}

function validKey(provider: Provider, model: string) {
  return (provider === "codex" || provider === "antigravity" || provider === "claude") && nonblank(model);
}

function validateRequest(request: PricingRequest) {
  if (request && typeof request === "object" && !Array.isArray(request)) {
    const { provider, model, timestampMs, uncachedInputTokens, cachedInputTokens,
      cacheCreationTokens, outputTokens, reasoningTokens } = request;
    const counts = [uncachedInputTokens, cachedInputTokens, cacheCreationTokens, outputTokens, reasoningTokens];
    if (validKey(provider, model) && integer(timestampMs) && counts.every(n => n === null || integer(n))
      && (reasoningTokens === null || outputTokens === null || reasoningTokens <= outputTokens)) {
      return { provider, model, timestampMs, uncachedInputTokens, cachedInputTokens, cacheCreationTokens, outputTokens };
    }
  }
  throw new Error("Invalid pricing request");
}

export function validateRate(row: RateEvidence): RateEvidence {
  if (row && typeof row === "object" && !Array.isArray(row)) {
    const { provider, model, category, source, version, effectiveFromMs, effectiveUntilMs, usdPerMillion } = row;
    if (validKey(provider, model) && ["input", "cacheRead", "cacheWrite", "output"].includes(category)
      && nonblank(source) && nonblank(version) && integer(effectiveFromMs) && integer(effectiveUntilMs)
      && effectiveFromMs < effectiveUntilMs
      && (usdPerMillion === null || (typeof usdPerMillion === "string" && /^\d+(?:\.\d{1,6})?$/.test(usdPerMillion)))) {
      return { provider, model, category, source, version, effectiveFromMs, effectiveUntilMs, usdPerMillion };
    }
  }
  throw new Error("Invalid rate evidence");
}

// Six decimal places per million tokens give twelve decimal places per token.
function usd(trillionths: bigint): string {
  const digits = trillionths.toString().padStart(13, "0");
  const fraction = digits.slice(-12).replace(/0+$/, "");
  return digits.slice(0, -12) + (fraction ? "." + fraction : "");
}

/** Price one request using only the supplied verified flat rates. */
export function priceUsage(request: PricingRequest, rates: readonly RateEvidence[]) {
  // Accessors on malformed objects can throw errors containing private data.
  let usage;
  try {
    usage = validateRequest(request);
  } catch {
    throw new Error("Invalid pricing request");
  }

  // Absence means no match. Null marks a conflict that later duplicates cannot resolve.
  const matches = new Map<Category, RateEvidence | null>();
  try {
    if (!Array.isArray(rates)) throw new Error("Invalid rate evidence");
    for (const rate of rates) {
      const row = validateRate(rate);
      if (row.provider !== usage.provider || row.model !== usage.model
        || usage.timestampMs < row.effectiveFromMs || usage.timestampMs >= row.effectiveUntilMs) continue;
      const prior = matches.get(row.category);
      if (prior === undefined) matches.set(row.category, row);
      else if (prior && (prior.source !== row.source || prior.version !== row.version
        || prior.effectiveFromMs !== row.effectiveFromMs || prior.effectiveUntilMs !== row.effectiveUntilMs
        || prior.usdPerMillion !== row.usdPerMillion)) matches.set(row.category, null);
    }
  } catch {
    throw new Error("Invalid rate evidence");
  }

  let subtotal = 0n;
  function price(category: Category, tokens: number | null): CategoryPrice {
    const match = matches.get(category);
    const unknown = { tokens, evidence: match ?? null, costUsd: null };
    if (tokens === null) return { ...unknown, status: "missing-count" };
    if (match === undefined) return { ...unknown, status: "missing-rate" };
    if (match === null) return { ...unknown, status: "ambiguous-rate" };
    if (match.usdPerMillion === null) return { ...unknown, status: "unsupported-rate" };

    const [whole, fraction = ""] = match.usdPerMillion.split(".");
    const cost = BigInt(whole + fraction.padEnd(6, "0")) * BigInt(tokens);
    subtotal += cost;
    return { tokens, evidence: match, costUsd: usd(cost), status: "known" };
  }

  const categories = {
    input: price("input", usage.uncachedInputTokens),
    cacheRead: price("cacheRead", usage.cachedInputTokens),
    cacheWrite: price("cacheWrite", usage.cacheCreationTokens),
    output: price("output", usage.outputTokens),
  };
  const knownSubtotalUsd = usd(subtotal);
  const totalUsd = Object.values(categories).every(c => c.status === "known") ? knownSubtotalUsd : null;
  return { categories, knownSubtotalUsd, totalUsd };
}
