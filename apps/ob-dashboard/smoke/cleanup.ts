import { openStore } from "../../cli/src/db/store.ts";
import { cleanupSmokeRun, validateSmokeRunId } from "../../cli/src/jasper-smoke.ts";

const [flag, id, ...extra] = Bun.argv.slice(2);
if (flag !== "--run-id" || !id || extra.length) throw new Error("Usage: bun apps/ob-dashboard/smoke/cleanup.ts --run-id <uuid>");
validateSmokeRunId(id);
const store = await openStore({ migrate: false });
try {
  console.log(`Removed ${await cleanupSmokeRun(store, id)} Test initiatives for ${id}`);
} finally {
  await store.close?.();
}
