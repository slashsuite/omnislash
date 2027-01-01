import { validateRate } from "../../../../platform/cli-coord/src/usage-pricing.ts";
import { buildUsageReport } from "../../../../platform/cli-coord/src/usage-report.ts";
import { formatUsageReport } from "../../../../platform/cli-coord/src/usage-report-text.ts";
import { renderSubcommandHelp } from "../help.ts";
import { printRaw } from "../output.ts";

const maxBytes = 256 * 1024;

function check(condition: unknown): asserts condition {
  if (!condition) throw new TypeError("Invalid snapshot");
}

// JSON.parse checks the grammar but silently replaces duplicate keys. Inspect string
// tokens first, decoding escapes before comparing keys in each container.
function parseSnapshot(input: Uint8Array): unknown {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(input);
  const stack: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{" || c === "[") {
      check(stack.length < 16);
      stack.push(new Set());
    } else if (c === "}" || c === "]") {
      check(stack.pop());
    } else if (c === '"') {
      const start = i;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
      }
      check(i < text.length);
      let next = i + 1;
      while (next < text.length && /\s/.test(text[next]!)) next++;
      if (text[next] === ":") {
        const key: string = JSON.parse(text.slice(start, i + 1));
        const keys = stack.at(-1);
        check(keys && !keys.has(key));
        keys.add(key);
      }
    }
  }
  // All string values are identifiers or decimal rates (a subset of this alphabet).
  return JSON.parse(text, (_, value: unknown) => {
    if (typeof value === "string") check(/^[a-zA-Z0-9./_:@+-]{1,128}$/.test(value));
    return value;
  });
}

function record(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).every(key => keys.includes(key)));
}

function rows(value: unknown): unknown[] {
  check(Array.isArray(value) && value.length <= 256);
  return value;
}

function rate(value: unknown) {
  record(value, ["provider", "model", "category", "source", "version", "effectiveFromMs", "effectiveUntilMs", "usdPerMillion"]);
  const { provider, model, category, source, version, effectiveFromMs, effectiveUntilMs, usdPerMillion } = value;
  check(provider === "codex" || provider === "claude" || provider === "antigravity");
  check(category === "input" || category === "cacheRead" || category === "cacheWrite" || category === "output");
  check(typeof model === "string" && typeof source === "string" && typeof version === "string");
  check(typeof effectiveFromMs === "number" && typeof effectiveUntilMs === "number");
  check(usdPerMillion === null || (typeof usdPerMillion === "string" && /^\d{1,18}(?:\.\d{1,6})?$/.test(usdPerMillion)));
  return validateRate({ provider, model, category, source, version, effectiveFromMs, effectiveUntilMs, usdPerMillion });
}

function preview(input: Uint8Array, json: boolean) {
  const snapshot = parseSnapshot(input);
  record(snapshot, ["observedAtMs", "observations", "attributionFacts", "rates"]);
  const { observedAtMs, observations, attributionFacts, rates } = snapshot;
  check(typeof observedAtMs === "number");
  const ids = ["provider", "responseId", "model", "machineId"];
  const counts = ["uncachedInputTokens", "cachedInputTokens", "cacheCreationTokens", "outputTokens", "reasoningTokens"];
  const sightings = rows(observations);
  for (const row of sightings) {
    record(row, [...ids, "timestampMs", "sessionId", "turnId", ...counts]);
    check(ids.every(key => typeof row[key] === "string") && typeof row.timestampMs === "number");
    for (const key of ["sessionId", "turnId"]) check(!(key in row) || typeof row[key] === "string");
    check(counts.every(key => row[key] === null || typeof row[key] === "number"));
  }
  // The report validates the cutoff and every fact, and reconciles even invalid mirrors.
  const report = buildUsageReport(observedAtMs, sightings, rows(attributionFacts), rows(rates).map(rate));
  return json ? JSON.stringify({ synthetic: true, ...report }) : "Synthetic usage preview only\n" + formatUsageReport(report);
}

function failure(message: string, code = 2) {
  process.stderr.write("error: " + message + "\n");
  return code;
}

export async function runUsageReport(argv: string[]): Promise<number> {
  const flags = new Set(["--synthetic", "--json", "-h", "--help"]);
  const words = argv.filter(arg => !flags.has(arg));
  const help = argv.filter(arg => arg === "--help" || arg === "-h" || arg === "help");
  if (new Set(argv).size !== argv.length || help.length > 1 ||
    words.join(" ") !== (words[0] === "help" ? "help usage report" : "usage report") ||
    (!help.length && !argv.includes("--synthetic"))) {
    return failure("usage: ob usage report --synthetic [--json] < sample.json");
  }
  if (help.length) {
    printRaw(renderSubcommandHelp("usage", "report") + "\n");
    return 0;
  }
  if (process.stdin.isTTY) return failure("Pipe a synthetic snapshot on stdin.");
  const input = Buffer.alloc(maxBytes);
  let length = 0;
  try {
    for await (const chunk of process.stdin) {
      if (length + chunk.length > maxBytes) return failure("Invalid synthetic snapshot.");
      input.set(chunk, length);
      length += chunk.length;
    }
  } catch {
    return failure("Cannot read synthetic snapshot.", 1);
  }
  let output;
  try {
    output = preview(input.subarray(0, length), argv.includes("--json"));
  } catch {
    return failure("Invalid synthetic snapshot.");
  }
  printRaw(output + "\n");
  return 0;
}
