import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { usageLedger, type UsageBatch, type UsageObservation } from "../src/usage-ledger";
import { reduceUsageRequests } from "../src/usage-requests";

test("starts empty", () => {
  using db = new Database();
  expect(usageLedger(db).lastSequence("air", "local")).toBe(0);
});

const event: UsageObservation = {
  machineId: "air", provider: "codex", responseId: "one", model: "sample", timestampMs: 4,
  uncachedInputTokens: 1, cachedInputTokens: 2, cacheCreationTokens: null, outputTokens: 5, reasoningTokens: 3,
  sessionId: "session", turnId: "turn",
};
const first: UsageBatch = {
  machineId: "air", producerId: "local", sequence: 1, sourceVersion: "a", capturedAtMs: 10, observations: [event],
};

function temporaryFile(run: (path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "usage-test-"));
  try {
    run(join(dir, "ledger.sqlite"));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("two connections share committed order, reject gaps and changed history, and retry after rollback", () => {
  temporaryFile(path => {
    using a = new Database(path);
    using b = new Database(path, { safeIntegers: true });
    const writer = usageLedger(a);
    const peer = usageLedger(b);
    writer.append(first);
    const next = { ...first, sequence: 2, sourceVersion: "b", observations: [event, { ...event, responseId: null }] };
    expect(() => peer.append({ ...next, sequence: 3 })).toThrow("gap");
    b.run("CREATE TEMP TRIGGER fail AFTER INSERT ON usage_batches BEGIN SELECT RAISE(FAIL, 'injected'); END");
    expect(() => peer.append(next)).toThrow("injected");
    expect(writer.lastSequence("air", "local")).toBe(1);
    expect(peer.page("air", "local", 0, 100)).toEqual([first]);
    b.run("DROP TRIGGER fail");
    peer.append(next);
    writer.append(next);
    const reversed = Object.fromEntries(Object.entries(event).reverse());
    peer.append(Object.fromEntries(Object.entries({ ...first, observations: [reversed] }).reverse()) as unknown as UsageBatch);
    for (const changed of [
      { ...first, sourceVersion: "b" }, { ...first, capturedAtMs: 11 },
      { ...first, observations: [{ ...event, sessionId: "changed" }] },
      { ...next, observations: [...next.observations].reverse() },
    ]) expect(() => writer.append(changed)).toThrow("Changed");
    expect(peer.lastSequence("air", "local")).toBe(2);
    expect(writer.page("air", "local", 0, 1)).toEqual([first]);
    expect(peer.page("air", "local", 1, 100)).toEqual([next]);
    expect(writer.page("air", "local", 2, 1)).toEqual([]);
    for (const [after, limit] of [[-1, 1], [1.2, 1], [0, 0], [0, 101], [0, 1.2]] as const) {
      expect(() => writer.page("air", "local", after, limit)).toThrow("Invalid");
    }
  });
});

test("reopen reconciles only keyed sightings and retains matching residuals with provenance", () => {
  temporaryFile(path => {
    const residual = { ...event, responseId: null };
    const other = { ...event, machineId: "desktop", cacheCreationTokens: 4, cachedInputTokens: null };
    const claude = { ...event, provider: "claude" } as const;
    const third = { ...event, provider: "antigravity" } as const;
    const conflict = { ...third, outputTokens: 6 };
    const { observations: _, ...origin } = first;
    const batch = { ...first, observations: [event, residual, third, claude] };
    {
      using db = new Database(path);
      const ledger = usageLedger(db);
      ledger.append({ ...first, machineId: "desktop", observations: [other] });
      ledger.append({ ...first, producerId: "mirror", observations: [event, conflict, residual] });
      ledger.append(batch);
    }
    using db = new Database(path);
    const ledger = usageLedger(db);
    ledger.append(batch);
    expect(ledger.page("air", "local", 0, 100)).toEqual([batch]);
    expect(ledger.page("desktop", "mirror", 0, 100)).toEqual([]);
    expect(ledger.lastSequence("Air", "local")).toBe(0);
    const result = ledger.reconcile();
    expect(result.keyed).toEqual(reduceUsageRequests([event, third, claude, other, event, conflict]));
    expect(result.keyed.requests).toHaveLength(2);
    expect(result.keyed.conflicts).toEqual([{ provider: "antigravity", responseId: "one" }]);
    expect(result.unresolved).toEqual([
      { ...origin, index: 1, observation: residual },
      { ...origin, producerId: "mirror", index: 2, observation: residual },
    ]);
    expect(readFileSync(path).includes("validation")).toBe(false);
  });
});

test("malformed fields fail atomically without echoing or storing rejected data", () => {
  temporaryFile(path => {
    using db = new Database(path);
    const ledger = usageLedger(db);
    const marker = "discard-this-fixture";
    const { reasoningTokens: _, ...missing } = event;
    const invalid = [
      null, { raw: marker }, { machineId: "" }, { producerId: " " }, { sourceVersion: "a\u0085b" },
      { sequence: 0 }, { sequence: 1.1 }, { sequence: 2 ** 53 }, { capturedAtMs: -1 },
      { observations: [] }, { observations: Array(1001).fill(event) }, { observations: Array(1) },
      { observations: Object.assign([event], { raw: marker }) },
      ...[missing, null, ...[
        { raw: marker }, { effort: marker }, { machineId: "desktop" }, { sessionId: undefined },
        { turnId: "" }, { responseId: "" }, { responseId: undefined }, { provider: "unknown" },
        { model: " padded" }, { timestampMs: -1 }, { cachedInputTokens: 2 ** 53 }, { reasoningTokens: 6 },
        { outputTokens: -1 }, { uncachedInputTokens: "1" }, { cacheCreationTokens: 0.1 },
      ].flatMap(change => [event, { ...event, responseId: null }].map(row => ({ ...row, ...change }))),
      Object.defineProperty({ ...event }, "model", { get() { throw new Error(marker); } }),
      ].map(row => ({ observations: [event, row] })),
    ];
    for (const change of invalid) {
      const batch = change === null ? null : { ...first, ...change };
      expect(() => ledger.append(batch as UsageBatch)).toThrow(/^Invalid usage ledger input$/);
    }
    expect(ledger.lastSequence("air", "local")).toBe(0);
    expect(ledger.reconcile().keyed.requests).toEqual([]);
    ledger.append({ ...first, observations: Array(1000).fill(event) });
    expect(ledger.page("air", "local", 0, 1)[0]?.observations).toHaveLength(1000);
    expect(readFileSync(path).includes(marker)).toBe(false);
  });
});

test("refuses an unknown schema version without changing it", () => {
  using db = new Database();
  db.run("PRAGMA user_version = 2");
  expect(() => usageLedger(db)).toThrow("Unsupported");
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
});

test("preserves safe integer checkpoints, cursors and payloads at the upper bound", () => {
  using db = new Database();
  const ledger = usageLedger(db);
  const max = Number.MAX_SAFE_INTEGER;
  // Seed the predecessor directly to avoid appending trillions of batches.
  db.run("INSERT INTO usage_batches VALUES (?, ?, ?)", [
    JSON.stringify(["air", "local"]), BigInt(max - 1), JSON.stringify({ ...first, sequence: max - 1 }),
  ]);
  const final = { ...first, sequence: max, capturedAtMs: max, observations: [{ ...event, cachedInputTokens: max }] };
  ledger.append(final);
  ledger.append(final);
  expect(ledger.lastSequence("air", "local")).toBe(max);
  expect(ledger.page("air", "local", max - 1, 1)).toEqual([final]);
  expect(ledger.page("air", "local", max, 1)).toEqual([]);
});
