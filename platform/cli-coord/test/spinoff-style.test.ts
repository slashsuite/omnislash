import { describe, expect, test } from "bun:test";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { asStore } from "../../../apps/cli/src/db/store.ts";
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
  buildStyleReport,
  parseStyleSince,
  renderStyleReport,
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
  test("parseStyleSince parses ISO dates and rejects invalid dates", () => {
    expect(parseStyleSince(undefined)).toBeNull();
    expect(parseStyleSince("2026-12-10")).toBe("2026-12-10T00:00:00.000Z");
    expect(() => parseStyleSince("")).toThrow(UsageError);
    expect(() => parseStyleSince("not-a-date")).toThrow(UsageError);
  });
});

describe("retired output style", () => {
  const key = "spinoff_output_style";

  test.each(["caveman-50", "caveman-ultra", "corrupt"])("ignores stale %s for builds, demos and trials", async (value) => {
    const db = openDb(freshDbPath());
    try {
      await setConfig(db, key, value);
      const demo = await createItem(db, { type: "task", title: "Demo item", tags: ["demo"] });
      for (const input of [
        makeEnqueueInput(),
        makeEnqueueInput({ ticketRef: demo, branch: "demo", worktree: "/wt/demo", baseSha: SHA_A, brief: "Demo brief" }),
        makeEnqueueInput({ ticketRef: "APP-13", branch: "app-13-a", worktree: "/wt/13-a", trialLeg: "a", trialModel: "claudeAgent:claude-sonnet-5-6", brief: "Trial only" }),
      ]) {
        const { row } = await enqueueSpinoff(db, input);
        expect(row.output_style).toBeNull();
        expect(row.brief).toBe(input.brief);
      }
    } finally {
      db.close();
    }
  });

  test("dedupe preserves a historical brief and style", async () => {
    const db = openDb(freshDbPath());
    try {
      await setConfig(db, key, "caveman-ultra");
      const brief = "Original\n\n<!-- ob-output-style: caveman-ultra -->\nOld directive";
      const { row } = await enqueueSpinoff(db, makeEnqueueInput({ brief }));
      db.query("UPDATE spinoff SET output_style = 'caveman-ultra' WHERE id = ?").run(row.id);
      const result = await enqueueSpinoff(db, makeEnqueueInput());
      expect(result.deduped).toBe(true);
      expect(result.row.id).toBe(row.id);
      expect(result.row.brief).toBe(brief);
      expect(result.row.output_style).toBe("caveman-ultra");
    } finally {
      db.close();
    }
  });

  test("CLI and API allow only off and empty writes", async () => {
    expect(DEFAULTS).not.toHaveProperty(key);
    const path = freshDbPath();
    const db = openDb(path);
    try {
      const api = createObApi({
        store: async () => asStore(db),
        token: () => ({ token: "test-token", path: "/nowhere", reason: null, message: null }),
      });
      const write = (value: string) => api(new Request(`https://example.test${OB_API_PREFIX}/config`, {
        method: "POST",
        headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      }));
      for (const value of ["caveman-50", "caveman-ultra", "bogus", " ", " off "]) {
        const result = await runCli(path, ["config", "set", key, value]);
        expect(result.code).toBe(2);
        expect(result.err).toContain("retired");
        expect((await write(value)).status).toBe(400);
      }
      for (const value of ["off", ""]) {
        expect((await runCli(path, ["config", "set", key, value])).code).toBe(0);
        expect(await (await write(value)).json()).toEqual({ key, value });
      }
    } finally {
      db.close();
    }
  });
});

describe("ob spinoff show renders style line", () => {
  test("prints style: when output_style is set and omits it when null", async () => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    const rNull = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-20", branch: "app-20", worktree: "/wt/20" }));
    const rStyled = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-21", branch: "app-21", worktree: "/wt/21" }));
    db.query("UPDATE spinoff SET output_style = 'caveman-ultra' WHERE id = ?").run(rStyled.row.id);
    db.close();

    expect(renderSpinoffShow(rNull.row, false)).not.toContain("style:");
    expect(renderSpinoffShow({ ...rStyled.row, output_style: "caveman-ultra" }, false)).toContain("  style:     caveman-ultra");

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
    const a = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-31", branch: "app-31", worktree: "/wt/31", complexity: 2 }));
    const b = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-32", branch: "app-32", worktree: "/wt/32", complexity: 2 }));
    const c = await enqueueSpinoff(db, makeEnqueueInput({ ticketRef: "APP-33", branch: "app-33", worktree: "/wt/33", complexity: 8 }));
    db.query(
      "UPDATE spinoff SET status = 'merged', output_style = 'caveman-ultra', launched_at = '2026-12-16T08:00:00.000Z', input_tokens = 1000, output_tokens = 200, cache_read_tokens = 2000, total_tokens = 3200, verdict = 'landable' WHERE id = ?",
    ).run(a.row.id);
    db.query(
      "UPDATE spinoff SET status = 'merged', output_style = 'normal', launched_at = '2026-12-16T09:00:00.000Z', input_tokens = 1000, output_tokens = 400, cache_read_tokens = 2000, total_tokens = 3400, verdict = 'landable' WHERE id = ?",
    ).run(b.row.id);
    db.query(
      "UPDATE spinoff SET status = 'merged', output_style = 'caveman-ultra', launched_at = '2026-12-01T09:00:00.000Z', input_tokens = 5000, output_tokens = 1000, cache_read_tokens = 10000, total_tokens = 16000, verdict = 'needs-human' WHERE id = ?",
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

describe("help and docs", () => {
  test("help and CLI docs document spinoff style-report", () => {
    const help = renderSubcommandHelp("spinoff", "style-report");
    expect(help).toContain("spinoff style-report");
    expect(help).toContain("--since");
    const docs = cliDocs();
    expect(docs).toContain("spinoff style-report");
  });

});
