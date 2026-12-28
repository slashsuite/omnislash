import { openLink } from "../src/jasper-link.ts";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { openStore, type Store } from "../src/db/store.ts";
import { raiseIncident, readIncident, renderIncidentMailFor, unroutedIncidents } from "../src/incident.ts";
import { needsYouFor, sendPendingMail } from "../src/needs-you.ts";

const routing = { io: "io@example.com", deputyIo: "deputy.io@example.com" };
const raisedBy = "oncall@example.com";
const details = "PRJ-14 private evidence";
const input = { raisedBy, source: "staff" as const, details };
const receivedAt = "2026-01-11T12:00:00.000Z";
const later = "2026-01-11T12:06:00.000Z";
const deps = { routing, now: () => receivedAt, checkDetails: async () => ({ verdict: "pass" as const }) };
const single = { ...deps, routing: { ...routing, deputyIo: null } };
let store: Store;
let dir: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "incident-"));
  store = await openStore({ kind: "sqlite", path: join(dir, "test.db"), create: true });
});
afterEach(async () => {
  await store.close?.();
  rmSync(dir, { recursive: true, force: true });
});

const mails = () => store.q.select().from(store.t.mailOutbox);
async function render(kind: string, ref: string, db: Store, mailId: number) {
  expect(kind).toBe("incident_raised");
  return renderIncidentMailFor(db, ref, "https://example.com", mailId);
}

test("receipt is visible on another connection before checking, saved body follows current grants", async () => {
  let visible: unknown;
  const result = await raiseIncident(store, { ...input, raisedBy: " OnCall@Example.com " }, {
    ...deps, async checkDetails(text) {
      const reader = await openStore({ kind: "sqlite", path: join(dir, "test.db") });
      try {
        visible = [text, await reader.q.select().from(reader.t.incident), await needsYouFor(reader, routing.io)];
      } finally { await reader.close?.(); }
      return { verdict: "pass" };
    },
  });
  const { ref } = result;
  expect(ref).toMatch(/^INC-[0-9A-HJKMNP-TV-Z]{10}$/);
  expect(result).toEqual({ ref, receivedAt, detailState: "saved" });
  expect(visible).toEqual([details, [expect.objectContaining({ ref, raised_by: raisedBy, detail_state: "pending" })],
    [{ ref, kind: "incident", created_at: receivedAt }]]);
  expect(await store.q.select().from(store.t.event)).toEqual([expect.objectContaining({
    source: "jasper", type: "incident.raised", actor: raisedBy, payload: JSON.stringify({ ref }),
  })]);
  expect(await needsYouFor(store, raisedBy)).toEqual([]);
  for (const viewer of [routing.io, routing.deputyIo]) {
    expect(await readIncident(store, ref, viewer, routing)).toMatchObject({ ref, detail_state: "saved", body: details });
  }
  for (const viewer of [raisedBy, "other@example.com", routing.deputyIo]) {
    expect(await readIncident(store, ref, viewer, single.routing)).toBeNull();
  }
  expect(await readIncident(store, "unknown", routing.io, routing)).toBeNull();
});

test("outbox failure rolls back receipt and entries", async () => {
  store.sqlite!.exec("CREATE TRIGGER reject_mail BEFORE INSERT ON mail_outbox BEGIN SELECT RAISE(ABORT, 'test'); END");
  await expect(raiseIncident(store, input, deps)).rejects.toThrow();
  for (const t of [store.t.incident, store.t.needsYou, store.t.mailOutbox, store.t.event]) {
    expect(await store.q.select().from(t)).toEqual([]);
  }
});

for (const state of ["refused", "held", "check_failed", "rollback", "pending"] as const) {
  test(`${state} leaves routing intact and no evidence in any row`, async () => {
    if (state === "rollback" || state === "pending") {
      const when = state === "rollback" ? "WHEN NEW.detail_state = 'saved'" : "";
      store.sqlite!.exec(`CREATE TRIGGER reject_update BEFORE UPDATE ON incident ${when} BEGIN SELECT RAISE(ABORT, 'test'); END`);
    }
    const result = await raiseIncident(store, input, { ...deps, async checkDetails() {
      if (state === "refused") return { verdict: "refuse" };
      if (state === "held") return { verdict: "hold", holdId: "hold-id" };
      if (state === "check_failed") throw new Error(details);
      return { verdict: "pass" };
    } });
    expect(result.detailState).toBe(state === "rollback" ? "check_failed" : state);
    const { incident, incidentDetail, needsYou, mailOutbox, event } = store.t;
    const rows = await Promise.all([incident, incidentDetail, needsYou, mailOutbox, event].map(t => store.q.select().from(t)));
    expect(rows.map(group => group.length)).toEqual([1, 0, 2, 2, 1]);
    expect(rows[0]![0]).toMatchObject({ ref: result.ref, detail_state: result.detailState, detail_hold_id: state === "held" ? "hold-id" : null });
    expect(JSON.stringify(rows)).not.toContain(details);
  });
}

test("normalized routing, empty details, distinct references and collision retry", async () => {
  const same = { ...deps, routing: { io: " IO@Example.com ", deputyIo: routing.io } };
  const random = spyOn(crypto, "getRandomValues");
  try {
    const bytes = new Uint8Array(10);
    random.mockReturnValueOnce(bytes).mockReturnValueOnce(bytes);
    const first = await raiseIncident(store, { ...input, details: "" }, same);
    expect(first.detailState).toBe("none");
    expect(await mails()).toHaveLength(1);
    expect(await needsYouFor(store, " IO@example.com")).toHaveLength(1);
    expect(await readIncident(store, first.ref, "Io@Example.com", same.routing)).toBeTruthy();
    const second = await raiseIncident(store, { ...input, details: "" }, same);
    expect(second.ref).not.toBe(first.ref);
    expect(first.ref).toBe("INC-0000000000");
    await store.q.update(store.t.needsYou).set({ done_at: later }).where(eq(store.t.needsYou.ref, first.ref));
    expect(await needsYouFor(store, routing.io)).toEqual([{ kind: "incident", ref: second.ref, created_at: receivedAt }]);
  } finally { random.mockRestore(); }
});

test("concurrent sends and repeat run deliver only safe operator receipts", async () => {
  const alertKey = "private-alert-key";
  const { ref } = await raiseIncident(store, { ...input, source: "operator_alert", raisedBy: "job-name", alertKey }, deps);
  await store.q.insert(store.t.staffRole).values({ email: routing.io, role: "io", set_by: raisedBy, set_at: receivedAt });
  const sent: string[] = [];
  const run = () => sendPendingMail(store, { async send({ to, text, subject }) {
    sent.push(to);
    expect(subject).toBe(`Incident ${ref} needs you`);
    const url = text.split("\n")[1]!;
    expect(text).toBe(`${ref} received ${receivedAt}, raised from an operator alert\n${url}`);
    expect(url).toMatch(/^https:\/\/example\.com\/projects\/l\/[A-Za-z0-9_-]{43}$/);
    expect(url).not.toContain(ref);
    const link = await openLink(store, { employment: async () => "active" }, url.split("/").pop()!, routing.io);
    expect(link?.incident.ref).toBe(ref);
    await Bun.sleep(5);
  } }, render);
  await Promise.all([run(), run()]);
  await run();
  expect(await store.q.select().from(store.t.jasperLink)).toHaveLength(2);
  expect(sent.sort()).toEqual([routing.deputyIo, routing.io]);
  expect((await mails()).every(row => row.sent_at)).toBe(true);
});

test("five failed attempts reuse one incident link per outbox message", async () => {
  await raiseIncident(store, input, deps);
  const attempts: string[] = [];
  for (let i = 0; i < 5; i++) {
    await sendPendingMail(store, { async send({ text }) {
      attempts.push(text);
      throw new Error("Unavailable");
    } }, render);
  }
  expect((await mails()).map(row => row.attempts)).toEqual([5, 5]);
  expect(attempts).toHaveLength(10);
  expect(new Set(attempts).size).toBe(2);
  expect(await store.q.select().from(store.t.jasperLink)).toHaveLength(2);
});

test("ordinary failure records only name and status, releases claim for retry", async () => {
  await raiseIncident(store, input, single);
  await sendPendingMail(store, { async send() { throw Object.assign(new Error(details), { name: "HttpError", status: 503 }); } }, render);
  expect((await mails())[0]).toMatchObject({ attempts: 1, sent_at: null, claimed_at: null, claim_token: null, last_error: "HttpError 503" });
  await sendPendingMail(store, { async send() {} }, render);
  expect((await mails())[0]!.sent_at).toBeTruthy();
});

for (const fail of [true, false]) {
  test(`stale sender cannot overwrite replacement after late ${fail ? "failure" : "success"}`, async () => {
    await raiseIncident(store, input, single);
    const original = Promise.withResolvers<void>();
    const claimed = Promise.withResolvers<void>();
    const first = sendPendingMail(store, { async send() { claimed.resolve(); await original.promise; } }, render, { now: deps.now });
    await claimed.promise;
    await sendPendingMail(store, { async send() {} }, render, { now: () => later });
    const [replacement] = await mails();
    if (fail) original.reject(new Error(details));
    else original.resolve();
    await first;
    expect(replacement!.sent_at).toBe(later);
    expect(await mails()).toEqual([replacement!]);
  });
}

test("hung mailer receives abort and keeps claim until expiry", async () => {
  await raiseIncident(store, input, single);
  const signals: AbortSignal[] = [];
  const run = (time: string) => sendPendingMail(store, { send(_, signal) {
    signals.push(signal);
    return new Promise<void>(() => {});
  } }, render, { timeoutMs: 10, now: () => time });
  await run(receivedAt);
  expect(signals[0]!.aborted).toBe(true);
  expect((await mails())[0]).toMatchObject({ attempts: 1, last_error: "TimeoutError", claimed_at: receivedAt });
  await run(receivedAt);
  expect(signals).toHaveLength(1);
  await run("2026-01-11T12:03:00.000Z");
  expect(signals).toHaveLength(2);
});

test("only old unsent and missing routes need attention", async () => {
  await raiseIncident(store, input, deps);
  await sendPendingMail(store, { async send() {} }, render);
  const missing = await raiseIncident(store, input, { ...deps, routing: { ...routing, io: null } });
  expect(await mails()).toHaveLength(2);
  expect(await store.q.select().from(store.t.needsYou)).toHaveLength(2);
  const old = await raiseIncident(store, input, single);
  await raiseIncident(store, input, { ...deps, now: () => "2026-01-11T12:02:00.000Z" });
  const rows = await unroutedIncidents(store, later, 5);
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual({ ref: old.ref, unsent: 1 });
  expect(rows).toContainEqual({ ref: missing.ref, unsent: 0 });
});

test("a missing receipt cannot block later mail or overwrite an active claim", async () => {
  const t = store.t.mailOutbox;
  await store.q.insert(t).values({
    kind: "incident_raised", ref: "INC-GONE", created_at: receivedAt, to_email: routing.io,
  });
  await raiseIncident(store, input, single);
  const run = () => sendPendingMail(store, { async send() {} }, render, { now: deps.now });
  await run();
  const [missing, sent] = await mails().orderBy(t.id);
  expect(missing).toMatchObject({ attempts: 1, sent_at: null, last_error: "TypeError" });
  expect(sent!.sent_at).toBe(receivedAt);
  await store.q.update(t).set({ claimed_at: receivedAt, claim_token: "active" }).where(eq(t.id, missing!.id));
  await run();
  expect((await mails().orderBy(t.id))[0]).toMatchObject({ attempts: 1, claim_token: "active" });
});
