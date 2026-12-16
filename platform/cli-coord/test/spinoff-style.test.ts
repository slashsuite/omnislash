import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { freshDbPath, runCli } from "../../../apps/cli/test/helpers.ts";
import { renderSubcommandHelp } from "../../../apps/cli/src/cli.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { setConfig } from "../../../apps/cli/src/config.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { DEFAULTS } from "../../../apps/cli/src/settings.ts";
import { UsageError } from "../../../apps/cli/src/errors.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import type { ApiRequest, ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { cliDocs } from "../../../apps/cli/test/support/cli-docs.ts";
import { enqueueSpinoff, renderSpinoffShow, type EnqueueInput, type SpinoffRow } from "../src/commands/spinoff.ts";
import {
  OUTPUT_STYLE_MARKER,
  buildStyleReport,
  nextOutputStyle,
  parseOutputStyleSetting,
  parseStyleSince,
  renderStyleReport,
  withOutputStyleBrief,
  type StyleSource,
} from "../src/spinoff-style.ts";

const SHA_A = "a".repeat(40);

function makeStyleRow(over: Partial<StyleSource> = {}): StyleSource {
  return {
    status: "merged",
    output_style: "normal",
    launched_at: "2026-12-16T10:00:00.000Z",
    input_tokens: 1000,
    output_tokens: 500,
    cache_read_tokens: 2000,
    total_tokens: 3500,
    complexity: 5,
    tier: "medium",
    verdict: "landable",
    ...over,
  };
}

function makeEnqueueInput(over: Partial<EnqueueInput> = {}): EnqueueInput {
  return {
    ticketRef: "APP-1",
    repo: "/r/acme",
    branch: "app-1",
    mode: "interactive",
    brief: "Implement feature",
    worktree: "/wt/app-1",
    ...over,
  };
}

describe("spinoff-style pure helpers", () => {
  test("DEFAULTS sets spinoff_output_style to off", () => {
    expect(DEFAULTS.spinoff_output_style).toBe("off");
  });

  test("parseOutputStyleSetting accepts valid values, treats empty as off, and rejects invalid", () => {
    expect(parseOutputStyleSetting("off")).toBe("off");
    expect(parseOutputStyleSetting("")).toBe("off");
    expect(parseOutputStyleSetting("   ")).toBe("off");
    expect(parseOutputStyleSetting(null)).toBe("off");
    expect(parseOutputStyleSetting(undefined)).toBe("off");
    expect(parseOutputStyleSetting("caveman-50")).toBe("caveman-50");
    expect(parseOutputStyleSetting("caveman-ultra")).toBe("caveman-ultra");
    expect(() => parseOutputStyleSetting("ultra")).toThrow(UsageError);
    expect(() => parseOutputStyleSetting("on")).toThrow(UsageError);
    expect(() => parseOutputStyleSetting("caveman-100")).toThrow(UsageError);
  });

  test("nextOutputStyle returns null for off, caveman-ultra for caveman-ultra, and alternates for caveman-50", () => {
    expect(nextOutputStyle("off", null)).toBeNull();
    expect(nextOutputStyle("off", "normal")).toBeNull();
    expect(nextOutputStyle("caveman-ultra", null)).toBe("caveman-ultra");
    expect(nextOutputStyle("caveman-ultra", "caveman-ultra")).toBe("caveman-ultra");
    expect(nextOutputStyle("caveman-50", null)).toBe("caveman-ultra");
    expect(nextOutputStyle("caveman-50", "normal")).toBe("caveman-ultra");
    expect(nextOutputStyle("caveman-50", "caveman-ultra")).toBe("normal");
  });

  test("withOutputStyleBrief appends directive + exemptions only for caveman-ultra and is idempotent", () => {
    const base = "Build widget";
    expect(withOutputStyleBrief(base, null)).toBe(base);
    expect(withOutputStyleBrief(base, "normal")).toBe(base);

    const styled = withOutputStyleBrief(base, "caveman-ultra");
    expect(styled.startsWith(base)).toBe(true);
    expect(styled).toContain(OUTPUT_STYLE_MARKER);
    expect(styled).toContain("ob-caveman");
    expect(styled).toContain("commit messages");
    expect(styled).toContain("PR titles/bodies");
    expect(styled).toContain("`State:` lines");
    expect(styled).toContain("`ob agent register` notes");
    expect(styled).toContain("`needs-human` questions");
    expect(styled).toContain("safety warnings");

    // Idempotent on second application
    expect(withOutputStyleBrief(styled, "caveman-ultra")).toBe(styled);
  });

  test("parseStyleSince parses ISO dates and rejects invalid dates", () => {
    expect(parseStyleSince(undefined)).toBeNull();
    expect(parseStyleSince("2026-12-10")).toBe("2026-12-10T00:00:00.000Z");
    expect(() => parseStyleSince("")).toThrow(UsageError);
    expect(() => parseStyleSince("not-a-date")).toThrow(UsageError);
  });
});

describe("enqueueSpinoff output_style assignment", () => {
  test("spinoff_output_style='off' leaves output_style null and brief unchanged", async () => {
    const db = openDb(freshDbPath());
    try {
      const res = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-10", branch: "app-10", worktree: "/wt/10" }));
      expect(res.row.output_style).toBeNull();
      expect(res.row.brief).toBe("Implement feature");
    } finally {
      db.close();
    }
  });

  test("spinoff_output_style='caveman-50' alternates arms, skips demo/trial, preserves dedupe, and appends directive only to caveman-ultra", async () => {
    const db = openDb(freshDbPath());
    try {
      await setConfig(db, "spinoff_output_style", "caveman-50");

      const r1 = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-1", branch: "app-1", worktree: "/wt/1" }));
      expect(r1.row.output_style).toBe("caveman-ultra");
      expect(r1.row.brief).toContain(OUTPUT_STYLE_MARKER);
      expect(r1.row.brief).toContain("commit messages");

      // Demo row: stays null, brief untouched, does not disrupt alternation
      const demoId = await createItem(db, { type: "task", title: "Demo item", tags: ["demo"] });
      const demoRow = await enqueueSpinoff(
        db,
        makeEnqueueInput({
          ticketRef: demoId,
          branch: `demo/${demoId}`,
          worktree: "/wt/demo",
          baseSha: SHA_A,
          brief: "Demo brief",
        }),
      );
      expect(demoRow.row.output_style).toBeNull();
      expect(demoRow.row.brief).toBe("Demo brief");

      // Trial legs: stay null, brief untouched, do not disrupt alternation
      const trialA = await enqueueSpinoff(
        db,
        makeEnqueueInput({
          ticketRef: "APP-TRIAL",
          branch: "app-trial-a",
          worktree: "/wt/trial-a",
          trialLeg: "a",
          trialModel: "claudeAgent:claude-sonnet-5-5",
          brief: "Trial brief",
        }),
      );
      // Partial unique index idx_spinoff_active allows one pending/launching row per ticket_ref;
      // in a trial pair, leg a is launched before leg b is enqueued.
      db.query("UPDATE spinoff SET status = 'launched' WHERE id = ?").run(trialA.row.id);
      const trialB = await enqueueSpinoff(
        db,
        makeEnqueueInput({
          ticketRef: "APP-TRIAL",
          branch: "app-trial-b",
          worktree: "/wt/trial-b",
          trialLeg: "b",
          trialModel: "claudeAgent:claude-opus-5-5",
          brief: "Trial brief",
        }),
      );
      expect(trialA.row.output_style).toBeNull();
      expect(trialA.row.brief).toBe("Trial brief");
      expect(trialB.row.output_style).toBeNull();
      expect(trialB.row.brief).toBe("Trial brief");

      // Next regular row alternates from r1 ("caveman-ultra") -> "normal"
      const r2 = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-2", branch: "app-2", worktree: "/wt/2" }));
      expect(r2.row.output_style).toBe("normal");
      expect(r2.row.brief).toBe("Implement feature");

      // Deduped dispatch for APP-2 keeps existing output_style and brief untouched even if config changes
      await setConfig(db, "spinoff_output_style", "caveman-ultra");
      const deduped = await enqueueSpinoff(
        db,
        makeEnqueueInput({ ticketRef: "APP-2", branch: "app-2", worktree: "/wt/2", brief: "Different brief" }),
      );
      expect(deduped.deduped).toBe(true);
      expect(deduped.row.id).toBe(r2.row.id);
      expect(deduped.row.output_style).toBe("normal");
      expect(deduped.row.brief).toBe("Implement feature");

      // Back to caveman-50 -> alternates from r2 ("normal") -> "caveman-ultra"
      await setConfig(db, "spinoff_output_style", "caveman-50");
      const r3 = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-3", branch: "app-3", worktree: "/wt/3" }));
      expect(r3.row.output_style).toBe("caveman-ultra");
      expect(r3.row.brief).toContain(OUTPUT_STYLE_MARKER);

      const r4 = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-4", branch: "app-4", worktree: "/wt/4" }));
      expect(r4.row.output_style).toBe("normal");
      expect(r4.row.brief).toBe("Implement feature");
    } finally {
      db.close();
    }
  });

  test("spinoff_output_style='caveman-ultra' assigns caveman-ultra to every non-demo, non-trial row", async () => {
    const db = openDb(freshDbPath());
    try {
      await setConfig(db, "spinoff_output_style", "caveman-ultra");
      const r1 = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-11", branch: "app-11", worktree: "/wt/11" }));
      const r2 = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-12", branch: "app-12", worktree: "/wt/12" }));
      expect(r1.row.output_style).toBe("caveman-ultra");
      expect(r2.row.output_style).toBe("caveman-ultra");
      expect(r1.row.brief).toContain(OUTPUT_STYLE_MARKER);
      expect(r2.row.brief).toContain(OUTPUT_STYLE_MARKER);

      const trial = await enqueueSpinoff(
        db,
        makeEnqueueInput({
          ticketRef: "APP-13",
          branch: "app-13-a",
          worktree: "/wt/13-a",
          trialLeg: "a",
          trialModel: "claudeAgent:claude-sonnet-5-5",
          brief: "Trial only",
        }),
      );
      expect(trial.row.output_style).toBeNull();
      expect(trial.row.brief).toBe("Trial only");
    } finally {
      db.close();
    }
  });

  test("invalid spinoff_output_style throws UsageError on config set and enqueue", async () => {
    const dbPath = freshDbPath();
    const bad = await runCli(dbPath, ["config", "set", "spinoff_output_style", "bogus"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("spinoff_output_style must be one of");

    const good = await runCli(dbPath, ["config", "set", "spinoff_output_style", "caveman-50"]);
    expect(good.code).toBe(0);

    const db = openDb(dbPath);
    try {
      await setConfig(db, "spinoff_output_style", "corrupt");
      await expect(enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-99", branch: "app-99", worktree: "/wt/99" }))).rejects.toThrow(UsageError);
    } finally {
      db.close();
    }
  });
});

describe("ob spinoff show renders style line", () => {
  test("prints style: when output_style is set and omits it when null", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    await setConfig(db, "spinoff_output_style", "off");
    const rNull = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-20", branch: "app-20", worktree: "/wt/20" }));
    await setConfig(db, "spinoff_output_style", "caveman-ultra");
    const rStyled = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-21", branch: "app-21", worktree: "/wt/21" }));
    db.close();

    expect(renderSpinoffShow(rNull.row, false)).not.toContain("style:");
    expect(renderSpinoffShow(rStyled.row, false)).toContain("  style:     caveman-ultra");

    const showNull = await runCli(dbPath, ["spinoff", "show", String(rNull.row.id)]);
    expect(showNull.code).toBe(0);
    expect(showNull.out).not.toContain("style:");

    const showStyled = await runCli(dbPath, ["spinoff", "show", String(rStyled.row.id)]);
    expect(showStyled.code).toBe(0);
    expect(showStyled.out).toContain("  style:     caveman-ultra");
  });
});

describe("buildStyleReport & renderStyleReport", () => {
  test("a landed row with no token count stays out of the token figures and an unrecorded verdict counts as unknown", () => {
    const report = buildStyleReport(
      [
        makeStyleRow({ output_style: "caveman-ultra", total_tokens: 0, output_tokens: 0, verdict: null }),
        makeStyleRow({ output_style: "caveman-ultra", total_tokens: 500, output_tokens: 50, verdict: "landable" }),
        makeStyleRow({ output_style: "normal", total_tokens: 1000, output_tokens: 100, verdict: "landable" }),
      ],
      null,
    );
    expect(report.arms["caveman-ultra"].count).toBe(2);
    expect(report.arms["caveman-ultra"].tokens.total_tokens).toEqual({ n: 1, median: 500, mean: 500 });
    expect(report.arms["caveman-ultra"].verdicts.unknown).toBe(1);
    expect(report.delta.total_tokens.median_pct).toBe(-50);
  });

  test("computes exact counts, medians, means, percent deltas, complexity bands, and verdicts", () => {
    const rows: StyleSource[] = [
      // caveman-ultra (3 rows: bands 1-3, 4-6 via tier fallback, 7-10)
      makeStyleRow({
        output_style: "caveman-ultra",
        output_tokens: 100,
        input_tokens: 1000,
        cache_read_tokens: 2000,
        total_tokens: 3100,
        complexity: 2,
        tier: "simple",
        verdict: "landable",
      }),
      makeStyleRow({
        output_style: "caveman-ultra",
        output_tokens: 300,
        input_tokens: 2000,
        cache_read_tokens: 4000,
        total_tokens: 6300,
        complexity: null,
        tier: "medium", // complexityOf(null, "medium") = 5 -> band 4-6
        verdict: "needs-human",
      }),
      makeStyleRow({
        output_style: "caveman-ultra",
        output_tokens: 500,
        input_tokens: 3000,
        cache_read_tokens: 6000,
        total_tokens: 9500,
        complexity: 8,
        tier: "complex",
        verdict: "landable",
      }),
      // normal (2 rows -> even median!)
      makeStyleRow({
        output_style: "normal",
        output_tokens: 200,
        input_tokens: 1000,
        cache_read_tokens: 2000,
        total_tokens: 3200,
        complexity: 3,
        tier: "simple",
        verdict: "blocked",
      }),
      makeStyleRow({
        output_style: "normal",
        output_tokens: 600,
        input_tokens: 3000,
        cache_read_tokens: 6000,
        total_tokens: 9600,
        complexity: 9,
        tier: "complex",
        verdict: "partial",
      }),
      // Excluded rows: not merged, or null style
      makeStyleRow({ status: "launched", output_style: "caveman-ultra", output_tokens: 99999 }),
      makeStyleRow({ status: "failed", output_style: "normal", output_tokens: 99999 }),
      makeStyleRow({ status: "merged", output_style: null, output_tokens: 99999 }),
    ];

    const report = buildStyleReport(rows, null);
    expect(report.total).toBe(5);

    // caveman-ultra: output [100, 300, 500] -> median 300, mean 300
    // normal: output [200, 600] -> median 400, mean 400
    // delta: (300 - 400) / 400 = -25%
    expect(report.arms["caveman-ultra"].count).toBe(3);
    expect(report.arms.normal.count).toBe(2);
    expect(report.arms["caveman-ultra"].tokens.output_tokens).toEqual({ n: 3, median: 300, mean: 300 });
    expect(report.arms.normal.tokens.output_tokens).toEqual({ n: 2, median: 400, mean: 400 });
    expect(report.delta.output_tokens).toEqual({ median_pct: -25, mean_pct: -25 });

    // input_tokens: caveman [1000, 2000, 3000] med 2000 mean 2000; normal [1000, 3000] med 2000 mean 2000 -> 0%
    expect(report.delta.input_tokens).toEqual({ median_pct: 0, mean_pct: 0 });
    expect(report.delta.cache_read_tokens).toEqual({ median_pct: 0, mean_pct: 0 });

    // total_tokens: caveman [3100, 6300, 9500] med 6300 mean 6300; normal [3200, 9600] med 6400 mean 6400
    // delta: (6300 - 6400) / 6400 = -1.5625 -> -1.6%
    expect(report.delta.total_tokens).toEqual({ median_pct: -1.6, mean_pct: -1.6 });

    // Verdicts
    expect(report.arms["caveman-ultra"].verdicts).toEqual({ landable: 2, "needs-human": 1, blocked: 0, partial: 0, unknown: 0 });
    expect(report.arms.normal.verdicts).toEqual({ landable: 0, "needs-human": 0, blocked: 1, partial: 1, unknown: 0 });

    // Bands
    const byBand = Object.fromEntries(report.bands.map((b) => [b.band, b]));
    expect(byBand["1-3"]!.arms["caveman-ultra"].count).toBe(1);
    expect(byBand["1-3"]!.arms.normal.count).toBe(1);
    expect(byBand["1-3"]!.delta.output_tokens).toEqual({ median_pct: -50, mean_pct: -50 });

    expect(byBand["4-6"]!.arms["caveman-ultra"].count).toBe(1);
    expect(byBand["4-6"]!.arms.normal.count).toBe(0);
    expect(byBand["4-6"]!.delta.output_tokens).toEqual({ median_pct: null, mean_pct: null });

    expect(byBand["7-10"]!.arms["caveman-ultra"].count).toBe(1);
    expect(byBand["7-10"]!.arms.normal.count).toBe(1);
    expect(byBand["7-10"]!.delta.output_tokens).toEqual({ median_pct: -16.7, mean_pct: -16.7 });
  });

  test("--since filters by launched_at >= since", () => {
    const rows = [
      makeStyleRow({ output_style: "caveman-ultra", launched_at: "2026-12-09T23:59:59.000Z", output_tokens: 900 }),
      makeStyleRow({ output_style: "caveman-ultra", launched_at: "2026-12-10T00:00:00.000Z", output_tokens: 300 }),
      makeStyleRow({ output_style: "normal", launched_at: null, output_tokens: 500 }),
      makeStyleRow({ output_style: "normal", launched_at: "2026-12-12T12:00:00.000Z", output_tokens: 600 }),
    ];
    const report = buildStyleReport(rows, "2026-12-10T00:00:00.000Z");
    expect(report.total).toBe(2);
    expect(report.arms["caveman-ultra"].count).toBe(1);
    expect(report.arms.normal.count).toBe(1);
    expect(report.delta.output_tokens).toEqual({ median_pct: -50, mean_pct: -50 });
  });

  test("handles empty and single-arm datasets cleanly", () => {
    const empty = buildStyleReport([], null);
    expect(empty.total).toBe(0);
    expect(empty.delta.output_tokens).toEqual({ median_pct: null, mean_pct: null });
    expect(renderStyleReport(empty, "human")).toContain("no landed builds with an output_style stamp");

    const single = buildStyleReport([makeStyleRow({ output_style: "caveman-ultra", output_tokens: 250 })], null);
    expect(single.total).toBe(1);
    expect(single.arms["caveman-ultra"].count).toBe(1);
    expect(single.arms.normal.count).toBe(0);
    expect(single.delta.output_tokens).toEqual({ median_pct: null, mean_pct: null });
    const text = renderStyleReport(single, "human");
    expect(text).toContain("caveman-ultra 1 · normal 0");
    expect(text).toContain("delta - / -");
  });
});

describe("ob spinoff style-report CLI and API client routing", () => {
  async function seededDb(): Promise<string> {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    await setConfig(db, "spinoff_output_style", "caveman-50");
    const a = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-31", branch: "app-31", worktree: "/wt/31", complexity: 2 }));
    const b = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-32", branch: "app-32", worktree: "/wt/32", complexity: 2 }));
    const c = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-33", branch: "app-33", worktree: "/wt/33", complexity: 8 }));
    db.query(
      "UPDATE spinoff SET status = 'merged', launched_at = '2026-12-16T08:00:00.000Z', input_tokens = 1000, output_tokens = 200, cache_read_tokens = 2000, total_tokens = 3200, verdict = 'landable' WHERE id = ?",
    ).run(a.row.id);
    db.query(
      "UPDATE spinoff SET status = 'merged', launched_at = '2026-12-16T09:00:00.000Z', input_tokens = 1000, output_tokens = 400, cache_read_tokens = 2000, total_tokens = 3400, verdict = 'landable' WHERE id = ?",
    ).run(b.row.id);
    db.query(
      "UPDATE spinoff SET status = 'merged', launched_at = '2026-12-01T09:00:00.000Z', input_tokens = 5000, output_tokens = 1000, cache_read_tokens = 10000, total_tokens = 16000, verdict = 'needs-human' WHERE id = ?",
    ).run(c.row.id);
    db.close();
    return dbPath;
  }

  test("local CLI renders text, --json, -q, and respects --since", async () => {
    const dbPath = await seededDb();

    const text = await runCli(dbPath, ["spinoff", "style-report"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain("spinoff style-report — 3 landed build(s)");
    expect(text.out).toContain("caveman-ultra 2 · normal 1");
    expect(text.out).toContain("output_tokens");
    expect(text.out).toContain("by complexity band");

    const json = await runCli(dbPath, ["spinoff", "style-report", "--since", "2026-12-10", "--json"]);
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.out) as {
      total: number;
      since: string;
      delta: { output_tokens: { median_pct: number } };
    };
    expect(parsed.total).toBe(2);
    expect(parsed.since).toBe("2026-12-10T00:00:00.000Z");
    expect(parsed.delta.output_tokens.median_pct).toBe(-50);

    const quiet = await runCli(dbPath, ["spinoff", "style-report", "-q"]);
    expect(quiet.code).toBe(0);
    expect(quiet.out).toContain("caveman-ultra 2");
    expect(quiet.out).toContain("normal 1");
  });

  test("API client routes spinoff style-report through GET /spinoffs", async () => {
    const BASE = "https://ob.example.test";
    const calls: ApiRequest[] = [];
    const fakeRows: Partial<SpinoffRow>[] = [
      {
        id: 1,
        ticket_ref: "APP-41",
        repo: "/r/acme",
        branch: "app-41",
        worktree: "/wt/41",
        mode: "interactive",
        brief: "b",
        status: "merged",
        error: null,
        agent_id: null,
        request_at: "2026-12-15T00:00:00.000Z",
        launched_at: "2026-12-15T01:00:00.000Z",
        input_tokens: 1000,
        output_tokens: 300,
        cache_creation_tokens: 0,
        cache_read_tokens: 1000,
        total_tokens: 2300,
        base_sha: null,
        reported_at: null,
        launcher: "t3",
        launch_attempts: 1,
        session_id: null,
        engine: "claude",
        t3_thread_id: null,
        t3_run_id: null,
        item_id: null,
        tier: "medium",
        complexity: 5,
        model: "claude-sonnet-5-5",
        effort: null,
        verdict: "landable",
        output_style: "caveman-ultra",
      },
      {
        id: 2,
        ticket_ref: "APP-42",
        repo: "/r/acme",
        branch: "app-42",
        worktree: "/wt/42",
        mode: "interactive",
        brief: "b",
        status: "merged",
        error: null,
        agent_id: null,
        request_at: "2026-12-15T00:00:00.000Z",
        launched_at: "2026-12-15T02:00:00.000Z",
        input_tokens: 1000,
        output_tokens: 600,
        cache_creation_tokens: 0,
        cache_read_tokens: 1000,
        total_tokens: 2600,
        base_sha: null,
        reported_at: null,
        launcher: "t3",
        launch_attempts: 1,
        session_id: null,
        engine: "claude",
        t3_thread_id: null,
        t3_run_id: null,
        item_id: null,
        tier: "medium",
        complexity: 5,
        model: "claude-sonnet-5-5",
        effort: null,
        verdict: "landable",
        output_style: "normal",
      },
    ];

    const transport: ApiTransport = async (req) => {
      calls.push(req);
      const path = req.url.slice((BASE + OB_API_PREFIX).length).split("?")[0]!;
      if (req.method === "GET" && path === "/spinoffs") {
        return { status: 200, body: JSON.stringify({ spinoffs: fakeRows }) };
      }
      return { status: 404, body: JSON.stringify({ error: { code: "unknown_endpoint", message: path } }) };
    };

    const res = await runCli(
      freshDbPath(),
      ["spinoff", "style-report", "--since", "2026-12-14", "--json"],
      { api: { base: BASE, token: "test-tok", transport } },
    );
    expect(res.code).toBe(0);
    expect(calls.length).toBe(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(`${BASE}${OB_API_PREFIX}/spinoffs`);
    const parsed = JSON.parse(res.out) as { total: number; delta: { output_tokens: { median_pct: number } } };
    expect(parsed.total).toBe(2);
    expect(parsed.delta.output_tokens.median_pct).toBe(-50);

  });
});

describe("help, docs, and ob-caveman skill", () => {
  test("help and CLI docs document spinoff style-report", () => {
    const help = renderSubcommandHelp("spinoff", "style-report");
    expect(help).toContain("spinoff style-report");
    expect(help).toContain("--since");
    const docs = cliDocs();
    expect(docs).toContain("spinoff style-report");
  });

  test("skills/ob-caveman/SKILL.md defines ultra-caveman rules and structured-output exemptions", () => {
    const skill = readFileSync(join(import.meta.dir, "../../../skills/ob-caveman/SKILL.md"), "utf8");
    expect(skill).toContain("name: ob-caveman");
    expect(skill).toContain("ultra");
    expect(skill).toContain("→");
    expect(skill).toContain("Commit messages");
    expect(skill).toContain("PR titles and PR bodies");
    expect(skill).toContain("`State:` lines");
    expect(skill).toContain("`ob agent register` notes");
    expect(skill).toContain("`needs-human` questions");
    expect(skill).toContain("safety warnings");
  });
});
