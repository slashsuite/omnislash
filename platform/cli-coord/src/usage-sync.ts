import type { usageLedger } from "./usage-ledger";

type Ledger = ReturnType<typeof usageLedger>;

/**
 * The caller supplies distinct dedicated databases, a trusted append-only source
 * and exclusive write access to the receiving stream. Counts describe batches
 * through the initial source checkpoint, without asserting capture completeness.
 */
export function syncUsageStream(
  source: Ledger, receiver: Ledger, machineId: string, producerId: string, pageSize: number,
) {
  if (source === receiver || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new TypeError("Invalid usage sync input");
  }

  try {
    const highWater = source.lastSequence(machineId, producerId);
    const verified = receiver.lastSequence(machineId, producerId);
    if (!Number.isSafeInteger(highWater) || !Number.isSafeInteger(verified) || verified < 0 || verified > highWater) {
      throw new Error();
    }

    // A checkpoint alone cannot establish equality. Replay from the beginning
    // so a changed prefix stops the copy before any new batch is committed.
    let after = 0;
    while (after < highWater) {
      const limit = Math.min(pageSize, highWater - after);
      const page = source.page(machineId, producerId, after, limit);
      if (page.length !== limit) throw new Error();
      for (const batch of page) {
        if (batch.machineId !== machineId || batch.producerId !== producerId || batch.sequence !== after + 1) {
          throw new Error();
        }
        receiver.append(batch);
        after = batch.sequence;
      }
    }
    return { highWater, verified, appended: highWater - verified };
  } catch {
    // Database and decoding errors can contain observation data.
    throw new Error("Usage stream sync failed");
  }
}
