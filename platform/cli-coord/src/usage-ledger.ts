import { and, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Database } from "bun:sqlite";
import { reduceUsageRequests } from "./usage-requests";

export type UsageObservation = {
  machineId: string;
  provider: "codex" | "claude" | "antigravity";
  responseId: string | null;
  sessionId?: string;
  turnId?: string;
  model: string;
  timestampMs: number;
  uncachedInputTokens: number | null;
  cachedInputTokens: number | null;
  cacheCreationTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
};

export type UsageBatch = {
  machineId: string;
  producerId: string;
  sequence: number;
  sourceVersion: string;
  capturedAtMs: number;
  observations: readonly UsageObservation[];
};

type Unresolved = Omit<UsageBatch, "observations"> & { index: number; observation: UsageObservation };

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("Invalid usage ledger input");
}

function identifier(value: unknown) {
  check(typeof value === "string" && value.length && value.trim() === value && !/\p{Cc}/u.test(value));
}

function stream(machineId: string, producerId: string) {
  identifier(machineId);
  identifier(producerId);
  return JSON.stringify([machineId, producerId]);
}

function field(value: object, name: string) {
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  check(descriptor?.enumerable && "value" in descriptor);
  return descriptor.value;
}

// Snapshot only own data properties, in canonical order, before validating or encoding.
function snapshot(value: unknown): Record<string, unknown> {
  check(value !== null && typeof value === "object");
  const proto = Object.getPrototypeOf(value);
  check(proto === null || proto === Object.prototype);
  const data: Record<string, unknown> = Object.create(null);
  const names = Reflect.ownKeys(value);
  check(names.every(name => typeof name === "string"));
  for (const name of names.sort()) data[name] = field(value, name);
  return data;
}

function encode(input: UsageBatch) {
  try {
    const data = snapshot(input);
    check(Object.keys(data).length === 6);
    const { machineId, producerId, sequence, sourceVersion, capturedAtMs, observations } = data as UsageBatch;
    const key = stream(machineId, producerId);
    identifier(sourceVersion);
    check(Number.isSafeInteger(sequence) && sequence > 0);
    check(Number.isSafeInteger(capturedAtMs) && capturedAtMs >= 0);
    check(Array.isArray(observations) && Object.getPrototypeOf(observations) === Array.prototype);
    const length = observations.length;
    check(length >= 1 && length <= 1000 && Reflect.ownKeys(observations).length === length + 1);
    const rows = [];
    for (let i = 0; i < length; i++) {
      const row = snapshot(field(observations, String(i)));
      check(row.machineId === machineId);
      // Only the validation copy needs a key. The stored row retains its explicit null.
      const candidate = row.responseId === null ? { ...row, responseId: "validation" } : row;
      check(reduceUsageRequests([candidate]).requests.length === 1);
      rows.push(row);
    }
    return { key, sequence, payload: JSON.stringify({ machineId, producerId, sequence, sourceVersion, capturedAtMs, observations: rows }) };
  } catch {
    throw new TypeError("Invalid usage ledger input");
  }
}

const batches = sqliteTable("usage_batches", {
  stream: text("stream").notNull(),
  sequence: integer("sequence").notNull(),
  payload: text("payload").notNull(),
});

/** The caller owns a dedicated SQLite database and supplies screened metadata only. */
export function usageLedger(db: Database) {
  db.transaction(() => {
    const { user_version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
    if (Number(user_version) === 0) {
      db.run("CREATE TABLE usage_batches (stream TEXT, sequence INTEGER, payload TEXT NOT NULL, PRIMARY KEY(stream, sequence)) WITHOUT ROWID");
      db.run("PRAGMA user_version = 1");
    } else if (Number(user_version) !== 1) {
      throw new Error("Unsupported usage ledger version");
    }
  }).immediate();

  const orm = drizzle(db);
  const payloadOnly = { payload: batches.payload };

  // Cast on read to preserve safe integers even on connections with 32-bit integer results.
  function last(key: string) {
    const row = orm.select({ last: sql<string | null>`cast(max(${batches.sequence}) as text)` })
      .from(batches).where(eq(batches.stream, key)).get()!;
    return Number(row.last);
  }

  const commit = db.transaction(({ key, sequence, payload }: ReturnType<typeof encode>) => {
    const checkpoint = last(key);
    if (sequence <= checkpoint) {
      const previous = orm.select(payloadOnly).from(batches)
        .where(and(eq(batches.stream, key), eq(batches.sequence, sequence))).get();
      if (previous?.payload !== payload) throw new Error("Changed usage batch replay");
      return;
    }
    if (sequence !== checkpoint + 1) throw new Error("Usage batch sequence gap");
    orm.insert(batches).values({ stream: key, sequence, payload }).run();
  });

  return {
    append(batch: UsageBatch) {
      commit.immediate(encode(batch));
    },
    lastSequence(machineId: string, producerId: string) {
      return last(stream(machineId, producerId));
    },
    page(machineId: string, producerId: string, after: number, limit: number): UsageBatch[] {
      check(Number.isSafeInteger(after) && after >= 0 && Number.isInteger(limit) && limit >= 1 && limit <= 100);
      return orm.select(payloadOnly).from(batches)
        .where(and(eq(batches.stream, stream(machineId, producerId)), gt(batches.sequence, after)))
        .orderBy(batches.sequence).limit(limit).all().map(row => JSON.parse(row.payload));
    },
    reconcile() {
      const keyed: UsageObservation[] = [];
      const unresolved: Unresolved[] = [];
      for (const row of orm.select(payloadOnly).from(batches).orderBy(batches.stream, batches.sequence).all()) {
        const { observations, ...batch }: UsageBatch = JSON.parse(row.payload);
        observations.forEach((observation, index) => {
          if (observation.responseId === null) unresolved.push({ ...batch, index, observation });
          else keyed.push(observation);
        });
      }
      return { keyed: reduceUsageRequests(keyed), unresolved };
    },
  };
}
