

















import { leaseRealPgDb } from "./real-schema.ts";
import { runnerProgress } from "./stall-observer.ts";

runnerProgress("enter");
try {
  const lease = await leaseRealPgDb();
  runnerProgress("acquired");
  await lease.release();
  runnerProgress("ready");
} catch (error) {
  runnerProgress("error");
  throw error;
}
