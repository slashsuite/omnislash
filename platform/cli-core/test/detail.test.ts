import { sqliteStoreFor } from "../../../apps/cli/src/db/store.ts";
import { describe, expect, test } from "bun:test";
import { freshDb, registerTestProject, runCli } from "../../../apps/cli/test/helpers.ts";
import { addLink, addTags, attachLinear, createItem, getItem } from "../../../apps/cli/src/items.ts";
import { recordEvent, nowIso } from "../../../apps/cli/src/events.ts";
import { itemDetail } from "../../../apps/cli/src/detail.ts";
import { blockItem, closeItem, readyItem, reopenItem, setTodayRank, startItem } from "../../../apps/cli/src/workflow.ts";

// #46 — UI F5: the item-drawer read composition + the workflow-transition cores the dashboard's
// getItem / transitionItem server fns delegate to. Seeded against a fresh temp DB — no live DB/network.

describe("itemDetail composition (the `ob show`-level drawer read)", () => {
  test("composes fields + tags + links + linear ref + events + PRs + valid_next", async () => {
    const db = freshDb();
    await registerTestProject(db, { name: "acme", kind: "side" });
    const id = await createItem(db, { type: "task", title: "wire the drawer", body: "the F5 lever", projectId: "acme" });
    const other = await createItem(db, { type: "task", title: "dep", projectId: "acme" });
    await addTags(db, id, ["ui", "dashboard"]);
    await addLink(db, id, "blocks", other);
    await attachLinear(db, id, "https://linear.app/cue/issue/CUE-123/x");
    recordEvent(db, { ts: nowIso(), source: "github", type: "ready_for_review", itemId: id, payload: { pr: "acmecorp/acme#7", url: "https://github.com/x/7" } });
    recordEvent(db, { ts: nowIso(), source: "github", type: "review", itemId: id, payload: { pr: "acmecorp/acme#7" } });

    const d = await itemDetail(sqliteStoreFor(db), id);
    expect(d.id).toBe(id);
    expect(d.title).toBe("wire the drawer");
    expect(d.body).toBe("the F5 lever");
    expect(d.status).toBe("open");
    expect(d.kind).toBe("side");
    expect(d.tags).toEqual(["dashboard", "ui"]);
    expect(d.links.some((l) => l.other === other && l.rel_type === "blocks")).toBe(true);
    expect(d.linear?.linear_id).toBe("CUE-123");
    expect(d.events.length).toBe(2);
    // Two github events, one PR → collapsed to a single associated PR.
    expect(d.prs.length).toBe(1);
    expect(d.prs[0]!.pr).toBe("acmecorp/acme#7");
    // A side/basic-vocab open item can move to in_progress/ready/blocked/done.
    expect(d.valid_next).toContain("in_progress");
    expect(d.valid_next).toContain("done");
    expect(d.valid_next).not.toContain("qa"); // qa is cue-only vocab
  });

  test("throws on an unknown id", async () => {
    const db = freshDb();
    await expect(itemDetail(sqliteStoreFor(db), "999")).rejects.toThrow(/no item with id/);
  });
});

describe("workflow transition cores (the drawer's state actions)", () => {
  test("start → ready → close → reopen move the status and stamp closed_at", async () => {
    const db = freshDb();
    const id = await createItem(db, { type: "task", title: "t" });
    await startItem(db, id);
    expect((await getItem(db, id))!.status).toBe("in_progress");
    await readyItem(db, id);
    expect((await getItem(db, id))!.status).toBe("ready");
    await closeItem(db, id);
    expect((await getItem(db, id))!.status).toBe("done");
    expect((await getItem(db, id))!.closed_at).not.toBeNull();
    await reopenItem(db, id);
    expect((await getItem(db, id))!.status).toBe("open");
    expect((await getItem(db, id))!.closed_at).toBeNull();
  });

  test("block records reason + owner and rejects a double-block", async () => {
    const db = freshDb();
    const id = await createItem(db, { type: "task", title: "t" });
    await blockItem(db, id, "waiting on api", "sam");
    const row = (await getItem(db, id))!;
    expect(row.status).toBe("blocked");
    expect(row.block_reason).toBe("waiting on api");
    expect(row.block_owner).toBe("sam");
    await expect(blockItem(db, id, "again", null)).rejects.toThrow(/already blocked/);
  });

  test("rejects an invalid transition cleanly", async () => {
    const db = freshDb();
    const id = await createItem(db, { type: "task", title: "t" }); // open
    // open → ready is fine; open cannot go straight to 'merged' skipping? merged is reachable only from ready.
    await expect(reopenItem(db, id)).rejects.toThrow(/not closed/); // open item can't be reopened
    await startItem(db, id); // in_progress
    // in_progress → done is allowed; but a status the vocab doesn't hold must throw.
    // The old assertion was `expect(() => readyItem(...)).not.toThrow()`. readyItem returns a promise
    // now, so a rejection is what has to be ruled out, and awaiting it does exactly that: the test fails
    // on a rejection and passes otherwise. `.resolves.toBeDefined()` would be wrong here, since the
    // function resolves to undefined.
    await readyItem(db, id);
  });

  test("setTodayRank assigns explicit + auto ranks", async () => {
    const db = freshDb();
    const a = await createItem(db, { type: "task", title: "a" });
    const b = await createItem(db, { type: "task", title: "b" });
    expect(await setTodayRank(db, a, 5)).toBe(5);
    expect((await getItem(db, a))!.today_rank).toBe(5);
    expect(await setTodayRank(db, b)).toBe(6); // MAX(5)+1
    expect((await getItem(db, b))!.today_rank).toBe(6);
  });
});

test("closed ticket keeps distinct historical pull requests beyond both recent trails", async () => {
  const db = freshDb();
  await registerTestProject(db, { name: "web", kind: "side", remote: "git@github.com:acme/web.git" });
  const id = await createItem(db, { type: "task", projectId: "web", title: "Release", body: "https://github.com/acme/web/pull/99" });
  const ts = nowIso();
  db.query(`INSERT INTO spinoff (id,ticket_ref,repo,branch,worktree,mode,brief,status,request_at)
    VALUES (1,?,'web','release','/tmp/web','build','Release','landed',?),
           (2,?,'other','other','/tmp/other','build','Release','landed',?)`).run(id, ts, id, ts);
  const url = "https://github.com/acme/web/pull/";
  db.query("UPDATE task_detail SET pr_url=? WHERE item_id=?").run(url + "40", id);
  const transition = (payload: Record<string, unknown>) => recordEvent(db, {
    ts, itemId: id, source: "ob", type: "transition", payload: { spinoff_row: 1, ...payload },
  });
  transition({ to: "handed-off", note: "PR #43 ready\n\nProof: " + url + "97" });
  transition({ to: "landed", note: "landed #43" });
  transition({ event: "handoff", pr_urls: [url + "44", "https://github.com/acme/api/pull/44", "javascript:alert(1)"] });
  transition({ event: "land", pr_url: url + "45" });
  transition({ event: "handoff", note: "PR " + url + "46" });
  transition({ event: "land", note: "Merged #47", spinoff_row: 2 });
  transition({ event: "check", to: "landed", note: "PR #48" });
  for (const note of ["tier-fit: right " + url + "97", "No code " + url + "97", "Issue #97", "#97", "PR #97 and #98",
    url + "97 " + url + "98", "Done\n\nProof " + url + "97", "PR #0", "Proof " + url + "97", "Depends on " + url + "97"]) {
    transition({ to: "handed-off", note });
  }
  for (const pr_url of ["http://github.com/acme/web/pull/97", "https://github.com@evil.test/acme/web/pull/97",
    url + "0", url + "97/files", url + "97?tab=1", url + "97#issue", url + "97/../98"]) transition({ event: "land", pr_url });
  const github = (pr: string, link: string) => recordEvent(db, { ts, source: "github", type: "review", itemId: id, payload: { pr, url: link } });
  github("ACME/web#45", "javascript:bad");
  github("acme/web#49", "https://example.com/49");
  for (let i = 0; i < 55; i++) transition({ from: "building", to: "building", note: `Check ${i}` });
  await closeItem(db, id);
  const d = await itemDetail(sqliteStoreFor(db), id);
  expect(d.closed_at).not.toBeNull();
  expect(d.events).toHaveLength(50);
  expect(d.decisions).toHaveLength(50);
  expect(d.prs).toEqual([
    { pr: "acme/web#49", url: null, latest_type: "review", ts },
    { pr: "ACME/web#45", url: url + "45", latest_type: "review", ts },
    { pr: "acme/web#46", url: url + "46", latest_type: "handoff", ts },
    { pr: "acme/web#44", url: url + "44", latest_type: "handoff", ts },
    { pr: "acme/api#44", url: "https://github.com/acme/api/pull/44", latest_type: "handoff", ts },
    { pr: "acme/web#43", url: url + "43", latest_type: "land", ts },
    { pr: "acme/web#40", url: url + "40", latest_type: null, ts: null },
  ]);
  const local = await runCli(db.filename, ["show", id, "--json"]);
  expect(JSON.parse(local.out).prs).toEqual(d.prs);
});

test("repository-free GitHub labels never join by number alone", async () => {
  const db = freshDb();
  const id = await createItem(db, { type: "task", title: "Cross-project follow-up" });
  for (const type of ["review", "merged"]) {
    recordEvent(db, { ts: nowIso(), itemId: id, source: "github", type, payload: { pr: 43 } });
  }
  expect((await itemDetail(sqliteStoreFor(db), id)).prs.map(p => p.pr)).toEqual(["43", "43"]);
});

test("a saved repository label survives without turning free text into a link", async () => {
  const db = freshDb();
  const id = await createItem(db, { type: "task", title: "Saved label" });
  const save = db.query("UPDATE task_detail SET pr_url=? WHERE item_id=?");
  save.run("acme/web#43", id);
  expect((await itemDetail(sqliteStoreFor(db), id)).prs).toEqual([
    { pr: "acme/web#43", url: null, latest_type: null, ts: null },
  ]);
  save.run("43", id);
  expect((await itemDetail(sqliteStoreFor(db), id)).prs).toEqual([]);
});
