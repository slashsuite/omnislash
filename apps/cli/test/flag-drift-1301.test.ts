import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMAND_HELP, FLAGS, GLOBAL_FLAGS, renderSubcommandHelp } from "../src/cli.ts";
import { openDb } from "../src/db.ts";
import { fakeRepoDir, freshDbPath, runCli } from "./helpers.ts";
import { syncAwait } from "./sync-await.ts";
import { enqueueSpinoff, listSpinoffs, stampArgv } from "../../../platform/cli-coord/src/commands/spinoff.ts";








/**
 * Flags that appear inside a usage or flag spec but are not ob's. Listed by name with the reason
 * so a genuine new drift cannot hide behind a pattern.
 */
const NOT_OB_FLAGS = new Map<string, string>([]);

function collectDocumentedFlags(): Set<string> {
  const named = new Set<string>();
  const scan = (text: string) => {
    for (const m of text.matchAll(/--([a-z0-9-]+)/g)) named.add(m[1]!);
  };

  for (const f of GLOBAL_FLAGS) scan(f.flag);

  for (const meta of Object.values(COMMAND_HELP)) {
    for (const u of meta.usage) scan(u);
    for (const f of meta.flags ?? []) scan(f.flag);
    if (meta.subcommands) {
      for (const sub of Object.values(meta.subcommands)) {
        for (const u of sub.usage) scan(u);
        for (const f of sub.flags ?? []) scan(f.flag);
      }
    }
  }
  return named;
}

describe("the help text and the parser's flag table agree (1301)", () => {
  test("every flag in COMMAND_HELP and GLOBAL_FLAGS is in FLAGS", () => {
    const named = collectDocumentedFlags();

    expect(named.size).toBeGreaterThan(20);
    const missing = [...named].filter((f) => !(f in FLAGS) && !NOT_OB_FLAGS.has(f)).sort();
    expect(
      missing,
      missing.length
        ? `These flags are named in COMMAND_HELP/GLOBAL_FLAGS but are absent from FLAGS in apps/cli/src/cli.ts, so \`parseArgs\` rejects them: ${missing.join(", ")}. Add them to FLAGS, or stop naming them in apps/cli/src/help.ts.`
        : "",
    ).toEqual([]);
  });

  test("`spinoff stamp --engine` is accepted, and the engine lands on the row", async () => {


    const stampHelp = renderSubcommandHelp("spinoff", "stamp");
    expect(stampHelp).toContain("spinoff stamp --id <n> --outcome launched|failed");
    expect(stampHelp).toContain("--engine");

    const dbPath = freshDbPath();
    const worktree = mkdtempSync(join(tmpdir(), "ob-1301-wt-"));
    const db = openDb(dbPath);
    const { row } = syncAwait(
      enqueueSpinoff(db, {
        ticketRef: "1301",
        repo: fakeRepoDir(),
        branch: "1301-flag-drift",
        worktree,
        mode: "agent",
        brief: "b",
      }),
    );

    db.query("UPDATE spinoff SET status = 'launching' WHERE id = ?").run(row.id);
    db.close();

    const argv = stampArgv({
      id: row.id,
      outcome: "launched",
      worktree,
      base_sha: null,
      launcher: "headless",
      engine: "opencode",
    });
    expect(argv).toContain("--engine");
    const res = await runCli(dbPath, argv);
    expect(res.err).toBe("");
    expect(res.code).toBe(0);

    const after = openDb(dbPath);
    const rows = syncAwait(listSpinoffs(after, "launched"));
    after.close();
    rmSync(worktree, { recursive: true, force: true });

    expect(rows.map((r) => [r.engine, r.launcher])).toEqual([["opencode", "headless"]]);
  });

  test("a split launch's stamp records the launching machine's T3, not the server's", async () => {
    const dbPath = freshDbPath();
    const worktree = mkdtempSync(join(tmpdir(), "ob-stamp-host-wt-"));
    const db = openDb(dbPath);
    const { row } = syncAwait(
      enqueueSpinoff(db, { ticketRef: "APP-12", repo: fakeRepoDir(), branch: "app-12", worktree, mode: "agent", brief: "b", launcher: "t3" }),
    );
    db.query("UPDATE spinoff SET status = 'launching' WHERE id = ?").run(row.id);
    db.close();

    const argv = stampArgv({ id: row.id, outcome: "launched", worktree, base_sha: null, launcher: "t3", t3_thread_id: "thr-1", t3_host: "http://client.test:3773" });
    const res = await runCli(dbPath, argv);
    expect(res.err).toBe("");
    expect(res.code).toBe(0);

    const after = openDb(dbPath);
    const rows = syncAwait(listSpinoffs(after, "launched"));
    after.close();
    rmSync(worktree, { recursive: true, force: true });
    expect(rows.map((r) => [r.t3_thread_id, r.t3_host])).toEqual([["thr-1", "http://client.test:3773"]]);
  });

  test.each([
    ["sent over the ssh hop records no T3", "1", null],
    ["run on this machine records this machine's T3", undefined, "http://this-machine.test:3773"],
  ] as const)("a stamp with a thread and no --t3-host, %s", async (_what, hop, host) => {
    const dbPath = freshDbPath();
    const db = openDb(dbPath);
    const { row } = syncAwait(
      enqueueSpinoff(db, { ticketRef: "APP-12", repo: fakeRepoDir(), branch: "app-12", worktree: tmpdir(), mode: "agent", brief: "b", launcher: "t3" }),
    );
    db.query("UPDATE spinoff SET status = 'launching' WHERE id = ?").run(row.id);
    db.close();

    const before = { OB_REMOTE_HOP: process.env.OB_REMOTE_HOP, T3_BASE_URL: process.env.T3_BASE_URL };
    const set = (env: Record<string, string | undefined>) => {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    set({ OB_REMOTE_HOP: hop, T3_BASE_URL: "http://this-machine.test:3773" });
    try {
      const res = await runCli(dbPath, ["spinoff", "stamp", "--id", String(row.id), "--outcome", "launched", "--t3-thread", "thr-1"]);
      expect([res.code, res.err]).toEqual([0, ""]);
    } finally {
      set(before);
    }
    const after = openDb(dbPath);
    const rows = syncAwait(listSpinoffs(after, "launched"));
    after.close();
    expect(rows.map((r) => [r.t3_thread_id, r.t3_host])).toEqual([["thr-1", host]]);
  });
});
