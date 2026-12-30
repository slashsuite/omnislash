import { expect, test } from "bun:test";
import { openDb } from "../../../apps/cli/src/db.ts";
import { sqliteStoreFor, type Store } from "../../../apps/cli/src/db/store.ts";
import { recordArchitectMessage, deferArchitectMessage, listRoleMessages } from "../../../apps/cli/src/inbox.ts";
import { addTeam, moveProject } from "../../../apps/cli/src/team.ts";
import { freshDbPath, runCli, type CliResult } from "../../../apps/cli/test/helpers.ts";
import type { ApiTransport } from "../../../apps/cli/src/api/client.ts";
import { ADMIN_TOKEN, scopedUser, withScopedApi } from "./scoped-api-harness.ts";

const initial = { revision: 0, idleRevision: null, idle: false };
const accepted = { accepted: true };
const staleMessage = "Stale observation. Read activity again.";
const idleBody = { role: "architect", observedRevision: 0 };

type Run = (args: string[]) => Promise<CliResult>;

async function exercise(store: Store, run: Run): Promise<void> {
  await addTeam(store, { name: "t" });
  await addTeam(store, { name: "u" });
  const read = (team = "t", json = true) => run(["role", "activity", team, "architect", ...(json ? ["--json"] : [])]);
  const idle = (revision: string, json = true) => run(["role", "idle", "t", "architect", revision, ...(json ? ["--json"] : [])]);
  const mail = { team: "t", role: "architect", from: "owner", kind: "message", body: "Review", intent: "direct" } as const;
  const work = (transition: string) => recordArchitectMessage(store, "fixture", transition, { ...mail, clientKey: transition });
  const plain = (out: string) => ({ code: 0, out: out + "\n", err: "" });
  const json = (body: unknown) => plain(JSON.stringify(body));
  const stale = { code: 1, out: "", err: `error: ${staleMessage}\n` };

  expect(await read()).toEqual(json(initial));
  expect(await read("t", false)).toEqual(plain("revision 0 idleRevision null idle false"));
  expect(await idle("2147483647", false)).toEqual(stale);
  expect(await store.q.select().from(store.t.architectActivity)).toEqual([]);

  for (const value of ["", "-1", "+1", " 1", "1 ", "1\n", "1.0", "1e0", "0x1", "2147483648"]) {
    expect(await run(["--json", "role", "idle", "t", "architect", "--", value])).toMatchObject({ code: 2, out: "" });
  }
  for (const args of [
    ["activity"], ["activity", "t"], ["activity", "t", "sentinel"], ["activity", "t", "architect", "0"],
    ["idle", "t", "architect"], ["idle", "t", "muse", "0"], ["idle", "t", "architect", "0", "extra"],
    ["idle", "t", "architect", "0", "--reason", "idle"],
  ]) {
    expect(await run(["role", ...args])).toMatchObject({ code: 2, out: "" });
  }
  expect(await read("missing")).toMatchObject({ code: 1, out: "", err: expect.stringContaining("no team 'missing'") });
  expect(await run(["role", "idle", "missing", "architect", "0"])).toMatchObject({
    code: 1, out: "", err: expect.stringContaining("no team 'missing'"),
  });
  expect(await store.q.select().from(store.t.architectActivity)).toEqual([]);

  expect(await idle("0", false)).toEqual(plain("accepted"));
  expect(await idle("00")).toEqual(json(accepted));
  expect(await read()).toEqual(json({ revision: 0, idleRevision: 0, idle: true }));

  await deferArchitectMessage(store, { ...mail, clientKey: "deferred" });
  expect(await read()).toEqual(json({ revision: 0, idleRevision: 0, idle: true }));
  expect(await work("first")).toBe(true);
  expect(await work("first")).toBe(false);
  expect(await idle("0", false)).toEqual(stale);
  expect(await idle("0")).toEqual(stale);
  expect(await read()).toEqual(json({ revision: 1, idleRevision: 0, idle: false }));
  expect(await idle("01")).toEqual(json(accepted));
  expect(await read("t", false)).toEqual(plain("revision 1 idleRevision 1 idle true"));

  expect(await work("second")).toBe(true);
  expect(await read()).toEqual(json({ revision: 2, idleRevision: 1, idle: false }));
  expect(await idle("2", false)).toEqual(plain("accepted"));
  expect(await read()).toEqual(json({ revision: 2, idleRevision: 2, idle: true }));
  expect(await read("u")).toEqual(json(initial));

  expect((await listRoleMessages(store, "t", "architect")).map(m => m.client_key)).toEqual(["deferred", "first", "second"]);
  for (const table of [store.t.scheduledJob, store.t.scheduledJobRun, store.t.roleRun, store.t.teamHandoff, store.t.spinoff]) {
    expect(await store.q.select().from(table)).toEqual([]);
  }
}

test("activity and idle through the local CLI (SQLite)", async () => {
  const dbPath = freshDbPath();
  const db = openDb(dbPath);
  try {
    await exercise(sqliteStoreFor(db), (args) => runCli(dbPath, args));
  } finally {
    db.close();
  }
});

test("activity and idle through the remote CLI and team API (PostgreSQL)", async () => {
  const user = scopedUser("member");
  const other = scopedUser("without-teams");
  other.entry.families = ["items"];
  await withScopedApi([user.entry, other.entry], async ({ store, api, call }) => {
    const base = "https://ob.example.test";
    const replies: Array<{ status: number; body: unknown }> = [];
    const transport: ApiTransport = async (req) => {
      const res = await api(new Request(req.url, { method: req.method, headers: req.headers, body: req.body }));
      const body = await res.text();
      replies.push({ status: res.status, body: JSON.parse(body) });
      return { status: res.status, body };
    };
    await exercise(store, async (args) => {
      replies.length = 0;
      const cli = await runCli(freshDbPath(), args, { api: { base, token: ADMIN_TOKEN, transport } });
      if (cli.code === 2) expect(replies).toEqual([]);
      if (cli.code === 0) {
        expect(replies).toHaveLength(1);
        expect(replies[0]?.status).toBe(200);
        if (args.includes("--json")) expect(replies[0]?.body).toEqual(JSON.parse(cli.out));
      }
      if (cli.err.includes(staleMessage)) {
        expect(replies).toEqual([{ status: 409, body: { error: { code: "refused", message: staleMessage } } }]);
      }
      if (cli.err.includes("no team 'missing'")) expect(replies.map((reply) => reply.status)).toEqual([404]);
      return cli;
    });

    const read = (team: string, token: string | null, query = "?role=architect") => call(`/teams/${team}/activity${query}`, { token });
    const idle = (team: string, token: string | null, body: unknown = idleBody) => call(`/teams/${team}/idle`, { token, method: "POST", body });

    for (const query of ["", "?role=sentinel", "?role=architect&role=architect", "?role=architect&extra=1"]) {
      expect((await read("u", ADMIN_TOKEN, query)).status).toBe(400);
    }
    for (const body of [
      null, [], {}, { role: "architect" }, { observedRevision: 0 }, { ...idleBody, role: "sentinel" },
      { ...idleBody, extra: true },
      ...["0", null, true, -1, 0.5, 2_147_483_648].map((observedRevision) => ({ role: "architect", observedRevision })),
    ]) {
      expect((await idle("u", ADMIN_TOKEN, body)).status).toBe(400);
    }

    await moveProject(store, "alpha", "t");
    await moveProject(store, "beta", "u");
    expect((await read("t", null)).status).toBe(401);
    expect((await idle("u", null)).status).toBe(401);
    expect((await read("t", other.bearer)).status).toBe(403);
    expect((await idle("t", other.bearer)).status).toBe(403);
    expect((await read("u", user.bearer)).status).toBe(404);
    expect((await idle("u", user.bearer)).status).toBe(404);
    expect((await read("u", ADMIN_TOKEN)).body).toEqual(initial);

    expect(await read("t", user.bearer)).toMatchObject({ status: 200, body: { revision: 2, idleRevision: 2, idle: true } });
    expect(await idle("t", user.bearer, { ...idleBody, observedRevision: 2 })).toMatchObject({ status: 200, body: accepted });
  });
}, 60_000);
