import { getStore } from "../../apps/cli/src/db/store.ts";

if (process.env.OMNISLASH_STORE !== "postgres") throw new Error("Deployment requires Postgres");
const store = await getStore({ migrate: true });
await store.close();
