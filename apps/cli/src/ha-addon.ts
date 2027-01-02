import { AppError } from "./errors.ts";
import type { Store } from "./db/store.ts";
import { haCall } from "./notify.ts";







const ADDON_UPDATE_ENTITY = "update.cloudflared_update";

export async function cloudflaredAddonUpdate(store: Store, http: typeof fetch = fetch): Promise<boolean> {
  const res = await haCall(store, `/api/states/${ADDON_UPDATE_ENTITY}`, ADDON_UPDATE_ENTITY, {}, http);
  const state = await res.json().then((j) => (j as { state?: unknown } | null)?.state, () => undefined);
  if (state === "on") return true;
  if (state === "off") return false;
  throw new AppError(`Home Assistant gave no on/off state for ${ADDON_UPDATE_ENTITY}`);
}
