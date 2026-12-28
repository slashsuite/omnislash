// OB-2704: `ob spinoff handoff` read its own row's item back over the API by the row's internal id, as a bare
// number, and the host's typed-input guard (OB-1754) refused it once the id sequences had drifted: FL-15 is
// item 2641 and OB-2641 is another item, so "2641" read as ambiguous and the handoff stopped, with no ref, a
// row id or the typed key alike. Here the same drift is small: PS-1 is item 1 and OB-1 is item 2.
//
// The real CLI client talks to the real API server (createObApi) over a SQLite store, in process: no network.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshDbPath, runCli, omnislashTeamFor, registerTestProject } from "../../../apps/cli/test/helpers.ts";
import { openDb } from "../../../apps/cli/src/db.ts";
import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { createItem } from "../../../apps/cli/src/items.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { ApiClient, type ApiTransport } from "../../../apps/cli/src/api/client.ts";
import type { ApiCtx } from "../../../apps/cli/src/api/client-handlers.ts";
import { apiConflictSource } from "../../../apps/cli/src/api/spinoff-client.ts";
import { sha256Hex, type TokensLoad } from "../../../apps/cli/src/api/scoped-tokens.ts";
import { getItem } from "../../../apps/cli/src/items.ts";
import { OB_API_PREFIX } from "../../../apps/cli/src/api/contract.ts";
import { guardScopedRequest } from "../../../apps/cli/src/api/scope-guard.ts";
import { projectScopeFor } from "../../../apps/cli/src/project-scope.ts";
import { T3Error, type T3SendInput } from "../../../apps/cli/src/t3/client.ts";
import { __setReadyNoteRetryMs, __setT3Seam, type T3Seam } from "../../../apps/cli/src/t3/dispatch.ts";
import { registerAgent } from "../../cli-coord/src/agent.ts";
import { enqueueSpinoff } from "../../cli-coord/src/commands/spinoff.ts";
import { __setSh } from "../../cli-coord/test/sh-no-pr.ts";

const BASE = "https://ob.example.test";
const TOKEN = "a-test-bearer-token-that-is-long-enough";

const restores: Array<() => void> = [];
let restoreRetry: () => void = () => {};
beforeAll(() => {
  restoreRetry = __setReadyNoteRetryMs(0);
});
afterAll(() => restoreRetry());
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

/** A T3 that records what ob would deliver; it refuses, which the handoff reports as a warning, not a failure. */
function fakeT3(): { seam: T3Seam; sends: T3SendInput[] } {
  const sends: T3SendInput[] = [];
  const unused = (name: string) => async () => {
    throw new Error(`${name} is not used by the handoff`);
  };
  const seam = new Proxy({} as T3Seam, {
    get: (_t, key) =>
      key === "send"
        ? async (input: T3SendInput) => {
            sends.push(input);
            throw new T3Error("refused", "t3_thread_send: unavailable", "retry");
          }
        : key === "interrupt"
          ? async () => {}
          : key === "then"
            ? undefined // not a promise: an async seam lookup awaits it
            : unused(String(key)),
  });
  return { seam, sends };
}

/** id 1 = PS-1, id 2 = OB-1: the PS-1 row's item id "1" is also OB-1, a different item. */
async function drifted(opts: { scopedTokens?: () => TokensLoad } = {}) {
  const dbPath = freshDbPath();
  const db = openDb(dbPath);
  await registerTestProject(db, { name: "pixelslash", kind: "side" });
  const ps = await createItem(db, { type: "task", title: "ps one", projectId: "pixelslash" });
  const ob = await createItem(db, { type: "task", title: "ob one" });
  const wt = mkdtempSync(join(tmpdir(), "ob-wt-2704-"));
  restores.push(() => rmSync(wt, { recursive: true, force: true }));
  const { row } = await enqueueSpinoff(db, { ticketRef: "PS-1", repo: "/r/personal", branch: "ps-1", mode: "interactive", brief: "b", worktree: wt });
  db.query("UPDATE spinoff SET status = 'launched', agent_id = 'ps-1', launcher = 't3', t3_thread_id = 'builder-thread', item_id = ? WHERE id = ?").run(ps, row.id);
  await registerAgent(db, { id: "ps-1", ticket: "PS-1", branch: "ps-1", worktree: wt, status: "readying", ttlS: 900 });
  omnislashTeamFor(db, "pixelslash");
  await registerAgent(db, { id: "architect-main", worktree: "/r/omnibus", status: "planning", launcher: "t3", sessionId: "architect-thread", ttlS: 900 });
  const store = sqliteStoreFor(db);
  const api = createObApi({
    store: async () => store,
    token: () => ({ token: TOKEN, path: "/nowhere", reason: null, message: null }),
    ...(opts.scopedTokens ? { scopedTokens: opts.scopedTokens } : {}),
  });
  const transport: ApiTransport = async (req) => {
    const res = await api(
      new Request(req.url, { method: req.method, headers: req.headers, ...(req.body === undefined ? {} : { body: req.body }) }),
    );
    return { status: res.status, body: await res.text() };
  };
  const cli = (args: string[]) => runCli(freshDbPath(), args, { api: { base: BASE, token: TOKEN, transport } });
  const status = () => (db.query("SELECT status FROM spinoff WHERE id = ?").get(row.id) as { status: string }).status;
  return { db, ps, ob, wt, row, api, cli, status, transport };
}

/** A clean checkout with a State: line and no PR. */
function fakeGit(): void {
  restores.push(
    __setSh((cmd) => {
      const line = cmd.join(" ");
      if (line.includes("--porcelain")) return { ok: true, err: "", out: "" };
      if (line.includes("--fixed-strings")) return { ok: true, err: "", out: "" };
      if (line.includes("rev-list --count")) return { ok: true, err: "", out: "1\n" };
      return { ok: true, err: "", out: "State: landable\n" };
    }),
  );
}

describe("a handoff whose row's item id is also another project's number (OB-2704)", () => {
  test("the host reads an item by its resolved id (?by=id), and still refuses the same bare number typed", async () => {
    const { ps, api } = await drifted();
    const get = (path: string) => api(new Request(`${BASE}${OB_API_PREFIX}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
    const typed = await get(`/items/${ps}`);
    expect(typed.status).toBe(400);
    expect(await typed.text()).toMatch(/ambiguous/);
    const byId = await get(`/items/${ps}?by=id`);
    expect(byId.status).toBe(200);
    expect(((await byId.json()) as { item: { id: string } }).item.id).toBe(ps);
  });

  for (const how of [["PS-1"], [], ["row"]] as const) {
    test(`\`ob spinoff handoff ${how[0] ?? "(no argument)"}\` stamps the row instead of refusing it as ambiguous`, async () => {
      const { row, wt, cli, status } = await drifted();
      fakeGit();
      const fake = fakeT3();
      restores.push(__setT3Seam(fake.seam));
      const ref = how[0] === "row" ? String(row.id) : how[0];
      // with no argument the handoff picks the row whose worktree the caller stands in
      const here = process.cwd();
      process.chdir(wt);
      restores.push(() => process.chdir(here));
      const res = await cli(["spinoff", "handoff", ...(ref ? [ref] : []), "--note", "done"]);
      expect(res.err).not.toMatch(/ambiguous/);
      expect(res.out).toContain("PS-1 handed off");
      expect(status()).toBe("ready-for-gate");
    });
  }
});
// OS-334: the conflict note sent the row's item id bare, so the same drift refused it as ambiguous.
describe("a conflict note on a row whose item id is also another project's number (OS-334)", () => {
  test("the conflict note path writes to the row's own item, not refused as ambiguous", async () => {
    const { db, ps, ob, transport } = await drifted();
    const ctx = { client: new ApiClient({ base: BASE, token: TOKEN, transport }), mode: "quiet", flags: {}, args: [], cwd: "/", git: () => ({}) } as ApiCtx;
    const source = await apiConflictSource(ctx);
    await source.note({ ref: "PS-1", item_id: ps } as Parameters<typeof source.note>[0], "conflicts with ps-2");
    expect((await getItem(db, ps))?.body).toContain("conflicts with ps-2");
    expect((await getItem(db, ob))?.body ?? "").not.toContain("conflicts with ps-2");
  });

  test("`ob note 1` typed is still refused as ambiguous", async () => {
    const { db, ps, ob, cli } = await drifted();
    const res = await cli(["note", ps, "typed note"]);
    expect(res.err).toMatch(/ambiguous/);
    expect((await getItem(db, ps))?.body ?? "").not.toContain("typed note");
    expect((await getItem(db, ob))?.body ?? "").not.toContain("typed note");
  });

  test("a token scoped to another project gets 404 on POST /items/<colliding id>/notes?by=id", async () => {
    const SCOPED = "olga-scoped-token-0123456789abcdef0123456789ab";
    const { db, ps, api } = await drifted({
      scopedTokens: () => ({ entries: [{ user: "olga", sha256: sha256Hex(SCOPED), projects: ["omnibus"], families: ["items"] }], path: "/nowhere-tokens", message: null }),
    });
    const res = await api(
      new Request(`${BASE}${OB_API_PREFIX}/items/${ps}/notes?by=id`, {
        method: "POST",
        headers: { authorization: `Bearer ${SCOPED}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "scoped note" }),
      }),
    );
    expect(res.status).toBe(404);
    expect((await getItem(db, ps))?.body ?? "").not.toContain("scoped note");
  });

  test("a token scoped to the row's own project writes the note by id", async () => {
    const SCOPED = "pia-scoped-token-0123456789abcdef0123456789abc";
    const { db, ps, api } = await drifted({
      scopedTokens: () => ({ entries: [{ user: "pia", sha256: sha256Hex(SCOPED), projects: ["pixelslash"], families: ["items"] }], path: "/nowhere-tokens", message: null }),
    });
    const res = await api(
      new Request(`${BASE}${OB_API_PREFIX}/items/${ps}/notes?by=id`, {
        method: "POST",
        headers: { authorization: `Bearer ${SCOPED}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "scoped note" }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await getItem(db, ps))?.body).toContain("scoped note");
  });
});

// OS-335: pin the guard's `trusted: byId && action === "notes"`. Both colliding items must be visible to the
// token, or the handler's scope check settles the ambiguity on its own and the guard's trust goes unexercised.
describe("a token scoped to both colliding projects (OS-335)", () => {
  const BOTH = "bea-scoped-token-0123456789abcdef0123456789abcd";
  /** drifted(), with OB-1 moved into a second project "otherslash" so one token sees both items. */
  async function bothVisible() {
    const f = await drifted({
      scopedTokens: () => ({ entries: [{ user: "bea", sha256: sha256Hex(BOTH), projects: ["pixelslash", "otherslash"], families: ["items"] }], path: "/nowhere-tokens", message: null }),
    });
    await registerTestProject(f.db, { name: "otherslash", kind: "side" });
    f.db.query("UPDATE item SET project_id = 'otherslash' WHERE id = ?").run(f.ob);
    return f;
  }

  test("notes?by=id on the colliding id writes the row's own item (fails if the guard does not trust it)", async () => {
    const { db, ps, ob, api } = await bothVisible();
    const res = await api(
      new Request(`${BASE}${OB_API_PREFIX}/items/${ps}/notes?by=id`, {
        method: "POST",
        headers: { authorization: `Bearer ${BOTH}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "both note" }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await getItem(db, ps))?.body).toContain("both note");
    expect((await getItem(db, ob))?.body ?? "").not.toContain("both note");
  });

  test("the guard still refuses a non-notes action (tags) with by=id on the colliding id as ambiguous", async () => {
    const { db, ps } = await bothVisible();
    const scope = await projectScopeFor(db, ["pixelslash", "otherslash"]);
    const err = await guardScopedRequest(sqliteStoreFor(db), scope, "POST", ["items", ps, "tags"], async () => ({ tags: ["x"] }), true).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ status: 400 });
    expect(String((err as Error).message)).toMatch(/ambiguous/);
  });
});
