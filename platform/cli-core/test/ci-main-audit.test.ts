// A red run of main's own gate that fails on the dependency audit files one high ticket in the repo's project,
// names it in the sentinel note, and gets a note (never a close) when main is green again. Schedule and dispatch
// runs count as main's gate; a pull_request run does not. Repos are invented.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { openDb } from "../../../apps/cli/src/db.ts";
import { asStore, openStore, type Store } from "../../../apps/cli/src/db/store.ts";
import { leaseRealPgDb } from "../../../apps/cli/test/pg/real-schema.ts";
import { createObApi } from "../../../apps/cli/src/api/server.ts";
import { setSecret } from "../../../apps/cli/src/secrets.ts";
import { __setCiSend, __setGithubRest, GITHUB_WEBHOOK_PATH, handleRun, signWebhookBody, WEBHOOK_SECRET_NAME, type CiRun, type GithubRest } from "../../../apps/cli/src/ci-main.ts";
import { migratedDbPath, runCli } from "../../../apps/cli/test/helpers.ts";

const SECRET = "test-webhook-secret";
const KEY = randomBytes(32);
const AT = "2026-11-17T00:00:00Z";
const TITLE = "main gate fails on audit: acme/app · CI";

type Job = { name: string; conclusion: string; steps?: Array<{ name: string; conclusion: string }> };
const AUDIT_JOBS: Job[] = [
  { name: "gate", conclusion: "failure", steps: [{ name: "Install", conclusion: "success" }, { name: "Audit", conclusion: "failure" }, { name: "Test", conclusion: "skipped" }] },
  { name: "lint", conclusion: "success" },
];
const PLAIN_JOBS: Job[] = [{ name: "gate", conclusion: "failure", steps: [{ name: "Audit", conclusion: "success" }, { name: "Test", conclusion: "failure" }] }];

function rawRun(over: Record<string, unknown> = {}): Record<string, unknown> {
  const repo = (over.repository as { full_name?: string } | undefined)?.full_name ?? "acme/app";
  return {
    id: 100,
    name: "CI",
    workflow_id: 7,
    head_branch: "main",
    event: "schedule",
    status: "completed",
    conclusion: "failure",
    head_sha: "abcdef1234567890",
    head_commit: { message: "chore: bump" },
    html_url: `https://github.com/${repo}/actions/runs/${String(over.id ?? 100)}`,
    repository: { full_name: repo },
    ...over,
  };
}

let restores: Array<() => void> = [];
afterEach(() => {
  for (const r of restores.reverse()) r();
  restores = [];
});

async function rig() {
  const dbPath = migratedDbPath();
  const db = openDb(dbPath);
  db.query("INSERT INTO project_group (name, created_at) VALUES ('acme', ?)").run(AT);
  db.query("INSERT INTO project (id, name, kind, key, git_remote, created_at, group_name) VALUES ('app', 'app', 'side', 'AC', 'git@github.com:acme/app.git', ?, 'acme')").run(AT);
  db.query("INSERT INTO project (id, name, kind, key, git_remote, created_at) VALUES ('site', 'site', 'side', 'LS', 'https://github.com/lone/site.git', ?)").run(AT);
  const store: Store = asStore(db);
  await setSecret(store, WEBHOOK_SECRET_NAME, SECRET, KEY);
  const state = { jobs: AUDIT_JOBS, runs: {} as Record<string, unknown[]> };
  const rest: GithubRest = {
    async request<T>(_m: string, path: string): Promise<T> {
      if (/\/actions\/runs\/\d+\/jobs/.test(path)) return { jobs: state.jobs } as T;
      const m = path.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/runs\?(.*)$/);
      if (m) {
        expect(m[2]).not.toContain("event="); // GitHub takes one event per query: the events are filtered in code
        return { workflow_runs: state.runs[m[1]!] ?? [] } as T;
      }
      throw new Error(`unexpected GET ${path}`);
    },
  };
  let unrefuse: (() => void) | null = null;
  restores.push(__setGithubRest(rest), () => unrefuse?.());
  const pending: Promise<void>[] = [];
  const api = createObApi({
    store: async () => store,
    token: () => ({ token: "t", path: "/nowhere", reason: null, message: null }),
    secrets: { masterKey: { get: () => KEY } },
    ci: { defer: (w) => void pending.push(w()) },
  });
  let n = 0;
  return {
    db,
    dbPath,
    state,
    refuse(on: boolean) {
      unrefuse?.();
      unrefuse = on ? __setCiSend(async () => { throw new Error("connection refused"); }) : null;
    },
    async post(over: Record<string, unknown>) {
      const body = JSON.stringify({ action: "completed", workflow_run: rawRun(over), repository: { full_name: (over.repository as any)?.full_name ?? "acme/app" } });
      const res = await api(
        new Request(`https://ob.test${GITHUB_WEBHOOK_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-github-event": "workflow_run", "x-github-delivery": `d-${++n}`, "x-hub-signature-256": signWebhookBody(SECRET, body) },
          body,
        }),
      );
      await Promise.all(pending.splice(0));
      return res.status;
    },
    sent: () => db.query("SELECT body FROM role_message ORDER BY id").all().map((m: any) => m.body as string),
    tickets: (title = TITLE) =>
      db.query("SELECT i.id, i.ref, i.priority, i.status, i.closed_at, i.body, i.project_id FROM item i WHERE i.title = ? ORDER BY i.id").all(title) as Array<{
        id: string; ref: string | null; priority: number; status: string; closed_at: string | null; body: string; project_id: string;
      }>,
    noticeTickets: () => db.query("SELECT run_id, ticket_id FROM ci_main_notice ORDER BY run_id").all() as Array<{ run_id: string; ticket_id: string | null }>,
  };
}

describe("a red main gate on an audit", () => {
  test("a red schedule run through the webhook files one high ticket and the note names it", async () => {
    const r = await rig();
    expect(await r.post({ id: 100 })).toBe(202);
    const [ticket, ...more] = r.tickets();
    expect(more).toHaveLength(0);
    expect(ticket!.priority).toBe(2);
    expect(ticket!.project_id).toBe("app");
    expect(ticket!.closed_at).toBeNull();
    expect(ticket!.body).toContain("job:    gate");
    expect(ticket!.body).toContain("step:   Audit");
    expect(ticket!.body).toContain("https://github.com/acme/app/actions/runs/100");
    expect(ticket!.body).toContain("abcdef1234567890");
    expect(ticket!.ref).toMatch(/^AC-\d+$/);
    const sent = r.sent();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`ticket:     ${ticket!.ref}`);
    expect(r.noticeTickets()).toEqual([{ run_id: "100", ticket_id: ticket!.id }]);
  });

  test("the same through the catch-up, ob ci main --notify", async () => {
    const r = await rig();
    r.state.runs["acme/app"] = [rawRun({ id: 100 })];
    const res = await runCli(r.dbPath, ["ci", "main", "--notify"]);
    expect(res.code).toBe(0);
    expect(res.out).toContain("notify: told acme/app · CI run 100");
    const tickets = r.tickets();
    expect(tickets).toHaveLength(1);
    expect(r.sent()[0]).toContain(`ticket:     ${tickets[0]!.ref}`);
  });

  test("a second red run before green files no second ticket and names the same one", async () => {
    const r = await rig();
    await r.post({ id: 100 });
    await r.post({ id: 101, event: "push" });
    const tickets = r.tickets();
    expect(tickets).toHaveLength(1);
    const sent = r.sent();
    expect(sent).toHaveLength(2);
    for (const s of sent) expect(s).toContain(`ticket:     ${tickets[0]!.ref}`);
    expect(r.noticeTickets().map((x) => x.ticket_id)).toEqual([tickets[0]!.id, tickets[0]!.id]);
  });

  test("a refused inbox, then the catch-up retry, still gives one ticket", async () => {
    const r = await rig();
    r.refuse(true);
    await r.post({ id: 100 });
    expect(r.sent()).toHaveLength(0);
    expect(r.noticeTickets()).toHaveLength(0);
    expect(r.tickets()).toHaveLength(1);
    r.refuse(false);
    r.state.runs["acme/app"] = [rawRun({ id: 100 })];
    expect((await runCli(r.dbPath, ["ci", "main", "--notify"])).code).toBe(0);
    const tickets = r.tickets();
    expect(tickets).toHaveLength(1);
    expect(r.sent()).toHaveLength(1);
    expect(r.sent()[0]).toContain(`ticket:     ${tickets[0]!.ref}`);
  });

  test("a red run with no audit failure files no ticket and is told as before", async () => {
    const r = await rig();
    r.state.jobs = PLAIN_JOBS;
    await r.post({ id: 100 });
    expect(r.tickets()).toHaveLength(0);
    expect(r.db.query("SELECT count(*) AS n FROM item").get()).toEqual({ n: 0 });
    const sent = r.sent();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("failed:     gate");
    expect(sent[0]).not.toContain("ticket:");
  });

  test("a failed job named for the audit counts with no step", async () => {
    const r = await rig();
    r.state.jobs = [{ name: "audit", conclusion: "failure" }];
    await r.post({ id: 100 });
    const [ticket] = r.tickets();
    expect(ticket!.body).toContain("job:    audit");
    expect(ticket!.body).not.toContain("step:");
  });

  test("a project in no team gets the ticket; a repo with no ob project gets none", async () => {
    const r = await rig();
    await r.post({ id: 200, repository: { full_name: "lone/site" } });
    const lone = r.tickets("main gate fails on audit: lone/site · CI");
    expect(lone).toHaveLength(1);
    expect(lone[0]!.project_id).toBe("site");
    expect(lone[0]!.ref).toMatch(/^LS-\d+$/);
    expect(r.sent()).toHaveLength(0);
    await r.post({ id: 300, repository: { full_name: "stray/thing" } });
    expect(r.db.query("SELECT count(*) AS n FROM item").get()).toEqual({ n: 1 });
  });

  test("green after an audit ticket adds one note and leaves it open; a later red names it again", async () => {
    const r = await rig();
    await r.post({ id: 100 });
    await r.post({ id: 101, conclusion: "success" });
    const [ticket] = r.tickets();
    expect(ticket!.closed_at).toBeNull();
    expect(ticket!.body.match(/main is green again at abcdef1/g)).toHaveLength(1);
    expect(r.sent().at(-1)).toContain("main is green again");
    await r.post({ id: 102 });
    expect(r.tickets()).toHaveLength(1);
    expect(r.sent().at(-1)).toContain(`ticket:     ${ticket!.ref}`);
  });

  test("a green whose send is refused, then retried, adds the note once", async () => {
    const r = await rig();
    await r.post({ id: 100 });
    r.refuse(true);
    await r.post({ id: 101, conclusion: "success" });
    expect(r.tickets()[0]!.body).not.toContain("main is green again");
    r.refuse(false);
    await r.post({ id: 101, conclusion: "success" });
    expect(r.tickets()[0]!.body.match(/main is green again/g)).toHaveLength(1);
  });

  test("green notes the ticket even when nobody was told the red (a project in no team)", async () => {
    const r = await rig();
    await r.post({ id: 200, repository: { full_name: "lone/site" } });
    await r.post({ id: 201, conclusion: "success", repository: { full_name: "lone/site" } });
    const [ticket] = r.tickets("main gate fails on audit: lone/site · CI");
    expect(ticket!.body).toContain("main is green again");
    expect(ticket!.closed_at).toBeNull();
  });

  test("a ticket closed by hand before green means the next red files a new one", async () => {
    const r = await rig();
    await r.post({ id: 100 });
    r.db.query("UPDATE item SET status = 'done', closed_at = ? WHERE title = ?").run(AT, TITLE);
    await r.post({ id: 101 });
    expect(r.tickets()).toHaveLength(2);
  });

  test("a workflow_dispatch run counts; a pull_request run does not", async () => {
    const r = await rig();
    await r.post({ id: 100, event: "pull_request" });
    expect(r.sent()).toHaveLength(0);
    expect(r.tickets()).toHaveLength(0);
    await r.post({ id: 101, event: "workflow_dispatch" });
    expect(r.sent()).toHaveLength(1);
    expect(r.tickets()).toHaveLength(1);
  });
});

describe("on Postgres", () => {
  let store: Store;
  beforeEach(async () => {
    const lease = await leaseRealPgDb();
    store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  });

  test("two red runs at the same moment file one audit ticket", async () => {
    await store.q.insert(store.t.team).values({ name: "acme", created_at: AT });
    await store.q.insert(store.t.project).values({ id: "app", name: "app", kind: "side", key: "AC", git_remote: "git@github.com:acme/app.git", created_at: AT, team_name: "acme" });
    const rest: GithubRest = { request: async <T>() => ({ jobs: AUDIT_JOBS }) as T };
    const run: CiRun = { runId: "100", repo: "acme/app", workflowId: "7", workflow: "CI", branch: "main", event: "schedule", conclusion: "failure", sha: "abc", subject: "s", url: "u" };
    const outs = await Promise.all([handleRun(store, run, { rest }), handleRun(store, { ...run, runId: "101" }, { rest })]);
    expect(outs.map((o) => o.action)).toEqual(["told", "told"]);
    const items = (await store.q.select({ id: store.t.item.id }).from(store.t.item)) as Array<{ id: string }>;
    expect(items).toHaveLength(1);
    const rows = (await store.q.select({ ticket_id: store.t.ciMainNotice.ticket_id }).from(store.t.ciMainNotice)) as Array<{ ticket_id: string | null }>;
    expect(rows.map((x) => x.ticket_id)).toEqual([items[0]!.id, items[0]!.id]);
  });
});
