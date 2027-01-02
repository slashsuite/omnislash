import type { Ctx } from "../ctx.ts";
import { runCloudflare } from "../cloudflare.ts";
import { defaultMasterKey, getSecret } from "../secrets.ts";
import { sqliteStoreFor } from "../db/store.ts";
import { cloudflaredAddonUpdate } from "../ha-addon.ts";







export async function cmdCloudflare(ctx: Ctx): Promise<void> {
  const store = ctx.store ?? sqliteStoreFor(ctx.db);
  await runCloudflare(ctx.args, ctx.flags, ctx.mode, {
    fetch: ctx.cloudflareFetch ?? fetch,
    secret: (name) => getSecret(store, name, defaultMasterKey().get()),
    addonUpdate: () => cloudflaredAddonUpdate(store, ctx.haFetch ?? fetch),
  });
}