import { openStore } from "../../cli/src/db/store.ts";
import { cleanupSmokeRun, validateSmokeRunId } from "../../cli/src/jasper-smoke.ts";

export function cleanupRunId(args: string[]) {
  const [flag, id, ...extra] = args;
  if (flag !== "--run-id" || !id || extra.length) throw new Error("Usage: bun apps/ob-dashboard/smoke/cleanup.ts --run-id <uuid>");
  validateSmokeRunId(id);
  return id;
}

if (import.meta.main) {
  const id = cleanupRunId(Bun.argv.slice(2));
  const store = await openStore({ migrate: false });
  try {
    console.log(`Removed ${await cleanupSmokeRun(store, id)} Test initiatives for ${id}`);
  } finally {
    await store.close();
  }
}
