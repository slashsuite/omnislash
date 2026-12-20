import { getStore } from "../../apps/cli/src/db/store.ts";

export async function migrate(open: (options: { migrate: boolean }) => Promise<{ close(): Promise<void> }> = getStore) {
  const store = await open({ migrate: true });
  await store.close();
}

if (import.meta.main) {
  if (process.env.OMNISLASH_STORE !== "postgres") throw new Error("Deployment requires Postgres");
  await migrate();
}
