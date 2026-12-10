import { AppError } from "./errors.ts";
import type { Store } from "./db/store.ts";
import { defaultMasterKey, getSecret } from "./secrets.ts";
import { settingFor } from "./settings.ts";

// -----------------------------------------------------------------------------
// Whether the Home Assistant Cloudflared add-on has an update to install, read from its update entity
// (`update.cloudflared_update`, state "on" when one is available). The Supervisor's own add-on route needs an
// admin token and refuses the `ha` token with 401, so the entity is the route. The token is never echoed: a
// failure names the host and the HTTP status only.
// -----------------------------------------------------------------------------

export const ADDON_UPDATE_ENTITY = "update.cloudflared_update";

export async function cloudflaredAddonUpdate(store: Store, http: typeof fetch = fetch): Promise<boolean> {
  const token = await getSecret(store, "ha", defaultMasterKey().get());
  if (!token) throw new AppError("no `ha` token in the store (ob secret set ha)");
  const host = await settingFor(store, "ha_host");
  if (!host) throw new AppError("no ha_host setting (ob config set ha_host)");
  let res: Response;
  try {
    res = await http(`http://${host}:8123/api/states/${ADDON_UPDATE_ENTITY}`, { headers: { authorization: `Bearer ${token}` } });
  } catch (err) {
    throw new AppError(`Home Assistant at ${host} could not be reached: ${(err as Error).message}`);
  }
  if (res.status < 200 || res.status >= 300) throw new AppError(`Home Assistant at ${host} answered HTTP ${res.status} for ${ADDON_UPDATE_ENTITY}`);
  let state: unknown;
  try {
    state = ((await res.json()) as { state?: unknown }).state;
  } catch {
    state = undefined;
  }
  if (state === "on") return true;
  if (state === "off") return false;
  throw new AppError(`Home Assistant at ${host} gave no on/off state for ${ADDON_UPDATE_ENTITY}`);
}
