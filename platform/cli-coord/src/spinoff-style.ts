import type { Mode } from "../../../apps/cli/src/output.ts";
import { UsageError } from "../../../apps/cli/src/errors.ts";
import { complexityOf } from "../../../apps/cli/src/models-file.ts";
import type { SpinoffRow } from "./commands/spinoff.ts";
import { formatTokens } from "./spinoff-tokens.ts";

export const OUTPUT_STYLE_SETTINGS = ["off", "caveman-50", "caveman-ultra"] as const;
export type OutputStyleSetting = (typeof OUTPUT_STYLE_SETTINGS)[number];

export const OUTPUT_STYLE_ARMS = ["caveman-ultra", "normal"] as const;
export type OutputStyleArm = (typeof OUTPUT_STYLE_ARMS)[number];

export const COMPLEXITY_BANDS = ["1-3", "4-6", "7-10"] as const;
export type ComplexityBand = (typeof COMPLEXITY_BANDS)[number];

export const VERDICT_KEYS = ["landable", "needs-human", "blocked", "partial"] as const;
export type VerdictKey = (typeof VERDICT_KEYS)[number];

export const OUTPUT_STYLE_MARKER = "<!-- ob-output-style: caveman-ultra -->";

const CAVEMAN_ULTRA_DIRECTIVE = [
  OUTPUT_STYLE_MARKER,
  "Output style: `ob-caveman` (`ultra`). Apply to working chatter, progress updates, tool explanations, and final status recaps:",
  "- Strip filler, pleasantries, articles (`a`, `an`, `the`), and hedging. Use telegraphic fragments, technical shorthand, and `→` for causality.",
  "- Keep code blocks, shell commands, file paths, identifiers, and exact error strings verbatim.",
  "- Exemptions (always normal clear prose/format, NEVER caveman): commit messages, PR titles/bodies, `State:` lines, `ob agent register` notes, `needs-human` questions, and destructive/safety warnings.",
].join("\n");

/** Parse and validate `spinoff_output_style` ("off" | "caveman-50" | "caveman-ultra"; empty reads as "off"). Pure. */
export function parseOutputStyleSetting(raw: string | null | undefined): OutputStyleSetting {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "" || trimmed === "off") return "off";
  if (trimmed === "caveman-50" || trimmed === "caveman-ultra") return trimmed;
  throw new UsageError(
    `spinoff_output_style must be one of ${OUTPUT_STYLE_SETTINGS.join(", ")} (got '${raw ?? ""}')`,
  );
}

/** Pick the next output_style arm given the active setting and the most recent styled row's arm. Pure. */
export function nextOutputStyle(
  setting: OutputStyleSetting,
  lastStyle: string | null | undefined,
): OutputStyleArm | null {
  if (setting === "off") return null;
  if (setting === "caveman-ultra") return "caveman-ultra";
  return lastStyle === "caveman-ultra" ? "normal" : "caveman-ultra";
}

/** Append the compact inline ultra-caveman directive to a brief when `style === "caveman-ultra"`. Idempotent, pure. */
export function withOutputStyleBrief(brief: string, style: string | null | undefined): string {
  if (style !== "caveman-ultra") return brief;
  if (brief.includes(OUTPUT_STYLE_MARKER)) return brief;
  return brief.length > 0 ? `${brief}\n\n${CAVEMAN_ULTRA_DIRECTIVE}` : CAVEMAN_ULTRA_DIRECTIVE;
}

/** `--since` for `spinoff style-report`: ISO date or timestamp → normalized ISO string, or null when omitted. Pure. */
export function parseStyleSince(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const ms = Date.parse(raw);
  if (!raw.trim() || Number.isNaN(ms)) {
    throw new UsageError(
      `spinoff style-report: --since '${raw}' is not a date (try 2026-12-01 or 2026-12-01T09:00:00Z)`,
    );
  }
  return new Date(ms).toISOString();
}

/** Columns `spinoff style-report` reads. A projection of `SpinoffRow` so column renames fail typecheck here. */
export type StyleSource = Pick<
  SpinoffRow,
  | "status"
  | "output_style"
  | "launched_at"
  | "input_tokens"
  | "output_tokens"
  | "cache_read_tokens"
  | "total_tokens"
  | "complexity"
  | "tier"
  | "verdict"
>;

export interface MetricSummary {
  n: number;
  median: number | null;
  mean: number | null;
}

export interface TokenMetrics {
  output_tokens: MetricSummary;
  input_tokens: MetricSummary;
  cache_read_tokens: MetricSummary;
  total_tokens: MetricSummary;
}

export interface MetricDelta {
  median_pct: number | null;
  mean_pct: number | null;
}

export interface TokenDeltas {
  output_tokens: MetricDelta;
  input_tokens: MetricDelta;
  cache_read_tokens: MetricDelta;
  total_tokens: MetricDelta;
}

export type VerdictCounts = Record<VerdictKey, number>;

export interface ArmSummary {
  style: OutputStyleArm;
  count: number;
  tokens: TokenMetrics;
  verdicts: VerdictCounts;
}

export interface BandBreakdown {
  band: ComplexityBand;
  arms: Record<OutputStyleArm, ArmSummary>;
  delta: TokenDeltas;
}

export interface StyleReport {
  since: string | null;
  total: number;
  arms: Record<OutputStyleArm, ArmSummary>;
  delta: TokenDeltas;
  bands: BandBreakdown[];
}

const TOKEN_FIELDS = ["output_tokens", "input_tokens", "cache_read_tokens", "total_tokens"] as const;
type TokenField = (typeof TOKEN_FIELDS)[number];

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function summarizeNumbers(values: number[]): MetricSummary {
  const n = values.length;
  if (n === 0) return { n: 0, median: null, mean: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const med = n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return { n, median: round1(med), mean: round1(sum / n) };
}

function pctDelta(caveman: number | null, normal: number | null): number | null {
  if (caveman === null || normal === null || normal === 0) return null;
  return round1(((caveman - normal) / normal) * 100);
}

function summarizeArm(style: OutputStyleArm, rows: StyleSource[]): ArmSummary {
  const verdicts: VerdictCounts = { landable: 0, "needs-human": 0, blocked: 0, partial: 0 };
  const buckets: Record<TokenField, number[]> = {
    output_tokens: [],
    input_tokens: [],
    cache_read_tokens: [],
    total_tokens: [],
  };

  for (const r of rows) {
    for (const f of TOKEN_FIELDS) {
      const v = r[f];
      if (typeof v === "number" && Number.isFinite(v)) buckets[f].push(v);
    }
    const verdict = r.verdict;
    if (verdict === "landable" || verdict === "ready") verdicts.landable++;
    else if (verdict === "needs-human") verdicts["needs-human"]++;
    else if (verdict === "blocked") verdicts.blocked++;
    else if (verdict === "partial") verdicts.partial++;
  }

  return {
    style,
    count: rows.length,
    tokens: {
      output_tokens: summarizeNumbers(buckets.output_tokens),
      input_tokens: summarizeNumbers(buckets.input_tokens),
      cache_read_tokens: summarizeNumbers(buckets.cache_read_tokens),
      total_tokens: summarizeNumbers(buckets.total_tokens),
    },
    verdicts,
  };
}

function computeDeltas(caveman: ArmSummary, normal: ArmSummary): TokenDeltas {
  const pair = (f: TokenField): MetricDelta => {
    if (caveman.count === 0 || normal.count === 0) return { median_pct: null, mean_pct: null };
    return {
      median_pct: pctDelta(caveman.tokens[f].median, normal.tokens[f].median),
      mean_pct: pctDelta(caveman.tokens[f].mean, normal.tokens[f].mean),
    };
  };
  return {
    output_tokens: pair("output_tokens"),
    input_tokens: pair("input_tokens"),
    cache_read_tokens: pair("cache_read_tokens"),
    total_tokens: pair("total_tokens"),
  };
}

function bandOf(row: StyleSource): ComplexityBand | null {
  const c = complexityOf(row.complexity, row.tier);
  if (c === null) return null;
  if (c <= 3) return "1-3";
  if (c <= 6) return "4-6";
  return "7-10";
}

function isArm(style: string | null | undefined): style is OutputStyleArm {
  return style === "caveman-ultra" || style === "normal";
}

function launchedAtOrAfter(launchedAt: string | null, sinceIso: string, sinceMs: number): boolean {
  if (!launchedAt) return false;
  const ms = Date.parse(launchedAt);
  if (!Number.isNaN(ms) && !Number.isNaN(sinceMs)) return ms >= sinceMs;
  return launchedAt >= sinceIso;
}

/** Compute the caveman-ultra vs normal token-usage report over landed rows. Pure. */
export function buildStyleReport(allRows: StyleSource[], since: string | null): StyleReport {
  const sinceMs = since ? Date.parse(since) : Number.NaN;
  const rows = allRows.filter((r) => {
    if (r.status !== "merged") return false;
    if (!isArm(r.output_style)) return false;
    if (since !== null && !launchedAtOrAfter(r.launched_at, since, sinceMs)) return false;
    return true;
  });

  const cavemanRows = rows.filter((r) => r.output_style === "caveman-ultra");
  const normalRows = rows.filter((r) => r.output_style === "normal");

  const caveman = summarizeArm("caveman-ultra", cavemanRows);
  const normal = summarizeArm("normal", normalRows);

  const bands: BandBreakdown[] = COMPLEXITY_BANDS.map((band) => {
    const bCaveman = summarizeArm(
      "caveman-ultra",
      cavemanRows.filter((r) => bandOf(r) === band),
    );
    const bNormal = summarizeArm(
      "normal",
      normalRows.filter((r) => bandOf(r) === band),
    );
    return {
      band,
      arms: { "caveman-ultra": bCaveman, normal: bNormal },
      delta: computeDeltas(bCaveman, bNormal),
    };
  });

  return {
    since,
    total: rows.length,
    arms: { "caveman-ultra": caveman, normal },
    delta: computeDeltas(caveman, normal),
    bands,
  };
}

function fmtTok(n: number | null): string {
  return n === null ? "-" : formatTokens(Math.round(n));
}

function fmtPct(p: number | null): string {
  if (p === null) return "-";
  return `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
}

function fmtVerdicts(v: VerdictCounts): string {
  return `landable ${v.landable} · needs-human ${v["needs-human"]} · blocked ${v.blocked} · partial ${v.partial}`;
}

export function renderStyleReport(report: StyleReport, mode: Mode): string {
  if (mode === "json") return JSON.stringify(report, null, 2);
  if (mode === "quiet") {
    return OUTPUT_STYLE_ARMS.map((arm) => {
      const a = report.arms[arm];
      return `${arm} ${a.count} out_med=${fmtTok(a.tokens.output_tokens.median)} tot_med=${fmtTok(a.tokens.total_tokens.median)}`;
    }).join("\n");
  }

  const lines: string[] = [];
  lines.push(
    `spinoff style-report${report.since ? ` since ${report.since}` : ""} — ${report.total} landed build(s)`,
  );
  if (report.total === 0) {
    lines.push("  no landed builds with an output_style stamp");
    return lines.join("\n");
  }

  const c = report.arms["caveman-ultra"];
  const n = report.arms.normal;
  lines.push("");
  lines.push(`builds: caveman-ultra ${c.count} · normal ${n.count}`);
  lines.push("");
  lines.push("tokens (median / mean):");
  for (const field of TOKEN_FIELDS) {
    const label = field.padEnd(18);
    const cCell = `${fmtTok(c.tokens[field].median)} / ${fmtTok(c.tokens[field].mean)}`.padEnd(18);
    const nCell = `${fmtTok(n.tokens[field].median)} / ${fmtTok(n.tokens[field].mean)}`.padEnd(18);
    const dCell = `${fmtPct(report.delta[field].median_pct)} / ${fmtPct(report.delta[field].mean_pct)}`;
    lines.push(`  ${label} caveman-ultra ${cCell} normal ${nCell} delta ${dCell}`);
  }

  lines.push("");
  lines.push("verdicts:");
  lines.push(`  ${"caveman-ultra".padEnd(14)} ${fmtVerdicts(c.verdicts)}`);
  lines.push(`  ${"normal".padEnd(14)} ${fmtVerdicts(n.verdicts)}`);

  lines.push("");
  lines.push("by complexity band (output_tokens / total_tokens median):");
  for (const b of report.bands) {
    const bc = b.arms["caveman-ultra"];
    const bn = b.arms.normal;
    const cStr = `n=${bc.count} out ${fmtTok(bc.tokens.output_tokens.median)} tot ${fmtTok(bc.tokens.total_tokens.median)}`;
    const nStr = `n=${bn.count} out ${fmtTok(bn.tokens.output_tokens.median)} tot ${fmtTok(bn.tokens.total_tokens.median)}`;
    const dStr = `out ${fmtPct(b.delta.output_tokens.median_pct)} tot ${fmtPct(b.delta.total_tokens.median_pct)}`;
    lines.push(`  ${b.band.padEnd(5)} caveman-ultra (${cStr}) · normal (${nStr}) · delta ${dStr}`);
  }

  return lines.join("\n");
}

export function reportStyle(allRows: StyleSource[], since: string | null, mode: Mode): string {
  return renderStyleReport(buildStyleReport(allRows, since), mode);
}
