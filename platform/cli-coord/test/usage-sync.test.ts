import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { usageLedger, type UsageBatch, type UsageObservation } from "../src/usage-ledger";
import { reduceUsageRequests } from "../src/usage-requests";
import { syncUsageStream } from "../src/usage-sync";

function files(run: (air: string, desk: string, receiver: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "usage-sync-"));
  try {
    run(join(dir, "air"), join(dir, "desk"), join(dir, "receiver"));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const event: UsageObservation = {
  machineId: "air", provider: "codex", responseId: "shared", model: "sample", timestampMs: 4,
  uncachedInputTokens: 1, cachedInputTokens: 2, cacheCreationTokens: null, outputTokens: 5, reasoningTokens: 3,
};
function batch(sequence: number, observations = [event]): UsageBatch {
  return { machineId: observations[0]!.machineId, producerId: "local", sequence, sourceVersion: "a", capturedAtMs: 10, observations };
}

test("validates stream and bounds even for empty ledgers", () => {
  files((air, _, receiver) => {
    using a = new Database(air);
    using b = new Database(receiver);
    const source = usageLedger(a);
    const target = usageLedger(b);
    const sync = (size: number) => syncUsageStream(source, target, "air", "local", size);
    for (const size of [0, 101, 1.5, NaN, Infinity]) expect(() => sync(size)).toThrow();
    for (const size of [1, 100]) expect(sync(size)).toEqual({ highWater: 0, verified: 0, appended: 0 });
    expect(() => syncUsageStream(source, target, "", "local", 1)).toThrow();
    expect(() => syncUsageStream(source, target, "air", " ", 1)).toThrow();
    expect(() => syncUsageStream(source, source, "air", "local", 1)).toThrow();
  });
});

test("pages only through the initial checkpoint and verifies every replay", () => {
  files((air, _, receiver) => {
    using a = new Database(air);
    using b = new Database(receiver);
    const source = usageLedger(a);
    const target = usageLedger(b);
    for (let i = 1; i <= 5; i++) source.append(batch(i));
    const reads: number[][] = [];
    const writes: number[] = [];
    const { page } = source;
    const { append } = target;
    source.page = (machine, producer, after, limit) => {
      reads.push([after, limit]);
      if (reads.length === 1) source.append(batch(6));
      return page(machine, producer, after, limit);
    };
    target.append = row => {
      writes.push(row.sequence);
      append(row);
    };
    const sync = () => syncUsageStream(source, target, "air", "local", 2);
    expect(sync()).toEqual({ highWater: 5, verified: 0, appended: 5 });
    expect(reads).toEqual([[0, 2], [2, 2], [4, 1]]);
    expect(target.lastSequence("air", "local")).toBe(5);
    expect(sync()).toEqual({ highWater: 6, verified: 5, appended: 1 });
    writes.length = 0;
    expect(sync()).toEqual({ highWater: 6, verified: 6, appended: 0 });
    expect(writes).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

test("rejects an ahead receiver and changed earlier history before copying a suffix", () => {
  files((air, _, receiver) => {
    using a = new Database(air);
    using b = new Database(receiver);
    const source = usageLedger(a);
    const target = usageLedger(b);
    const sync = () => syncUsageStream(source, target, "air", "local", 1);
    target.append(batch(1));
    expect(sync).toThrow(/^Usage stream sync failed$/);
    target.append(batch(2));
    source.append(batch(1, [{ ...event, model: "private" }]));
    source.append(batch(2));
    source.append(batch(3));
    expect(sync).toThrow(/^Usage stream sync failed$/);
    expect(target.page("air", "local", 0, 10)).toEqual([batch(1), batch(2)]);
  });
});

test("rejects missing, skipped or misdirected batches and invalid checkpoints", () => {
  files((air, _, receiver) => {
    using a = new Database(air);
    using b = new Database(receiver);
    const source = usageLedger(a);
    const target = usageLedger(b);
    source.append(batch(1));
    const sync = () => syncUsageStream(source, target, "air", "local", 1);
    for (const page of [[], [batch(2)], [batch(1, [{ ...event, machineId: "desk" }])], [{ ...batch(1), producerId: "other" }]]) {
      source.page = () => page;
      expect(sync).toThrow(/^Usage stream sync failed$/);
    }
    source.page = () => { throw new Error("private"); };
    expect(sync).toThrow(/^Usage stream sync failed$/);
    const reads: number[][] = [];
    source.page = (_, __, after, limit) => {
      reads.push([after, limit]);
      return [];
    };
    source.lastSequence = () => 2 ** 53;
    expect(sync).toThrow();
    expect(target.lastSequence("air", "local")).toBe(0);
    expect(reads).toEqual([]);
    source.lastSequence = () => Number.MAX_SAFE_INTEGER;
    expect(sync).toThrow();
    expect(reads).toEqual([[0, 1]]);
  });
});

test("an interrupted append leaves a durable prefix which is rechecked after reopening", () => {
  files((air, _, receiver) => {
    using a = new Database(air);
    const source = usageLedger(a);
    for (let i = 1; i <= 4; i++) source.append(batch(i));
    {
      using db = new Database(receiver);
      const target = usageLedger(db);
      db.run("CREATE TEMP TRIGGER interrupt AFTER INSERT ON usage_batches WHEN NEW.sequence = 3 BEGIN SELECT RAISE(FAIL, 'private'); END");
      expect(() => syncUsageStream(source, target, "air", "local", 4)).toThrow(/^Usage stream sync failed$/);
    }
    using db = new Database(receiver);
    const target = usageLedger(db);
    expect(target.page("air", "local", 0, 10)).toEqual([batch(1), batch(2)]);
    const writes: number[] = [];
    const { append } = target;
    target.append = row => {
      writes.push(row.sequence);
      append(row);
    };
    expect(syncUsageStream(source, target, "air", "local", 1)).toEqual({ highWater: 4, verified: 2, appended: 2 });
    expect(writes).toEqual([1, 2, 3, 4]);
    expect(target.page("air", "local", 0, 10)).toEqual([batch(1), batch(2), batch(3), batch(4)]);
  });
});

for (const order of [["air", "desk"], ["desk", "air"]] as const) {
  test(`reconciles the keyed union after removing sources, starting with ${order[0]}`, () => {
    files((air, desk, receiver) => {
      const claude = { ...event, provider: "claude" } as const;
      const third = { ...event, provider: "antigravity" } as const;
      const residual = { ...event, responseId: null };
      const complement = { ...event, machineId: "desk", cachedInputTokens: null, cacheCreationTokens: 4 };
      const conflict = { ...third, machineId: "desk", outputTokens: 6 };
      const mirror = { ...claude, machineId: "desk" };
      const first = batch(1, [event, residual, claude, third]);
      {
        using a = new Database(air);
        using b = new Database(desk);
        using db = new Database(receiver);
        const hosts = { air: usageLedger(a), desk: usageLedger(b) };
        hosts.air.append(first);
        hosts.air.append({ ...batch(1), producerId: "other" });
        hosts.air.append(batch(1, [{ ...event, machineId: "elsewhere" }]));
        hosts.desk.append(batch(1, [complement, mirror, conflict]));
        const target = usageLedger(db);
        for (const machine of order) {
          expect(syncUsageStream(hosts[machine], target, machine, "local", 100).appended).toBe(1);
          expect(syncUsageStream(hosts[machine], target, machine, "local", 1).verified).toBe(1);
        }
      }
      rmSync(air);
      rmSync(desk);
      using db = new Database(receiver);
      const target = usageLedger(db);
      expect(target.lastSequence("air", "other")).toBe(0);
      expect(target.lastSequence("elsewhere", "local")).toBe(0);
      const { keyed, unresolved } = target.reconcile();
      expect(keyed).toEqual(reduceUsageRequests([event, claude, third, complement, mirror, conflict]));
      expect(keyed.requests).toHaveLength(2);
      expect(keyed.conflicts).toEqual([{ provider: "antigravity", responseId: "shared" }]);
      const { observations: _, ...origin } = first;
      expect(unresolved).toEqual([{ ...origin, index: 1, observation: residual }]);
    });
  });
}
