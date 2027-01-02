






import type { Store } from "../cli/src/db/store.ts";

const SLOT = Symbol.for("ob-dashboard.store");

type Slot = { [SLOT]?: () => Promise<Store> };

/** Hand the server functions their store getter. serve.ts calls it once, before Bun.serve. */
export function provideStore(get: () => Promise<Store>): void {
  (globalThis as Slot)[SLOT] = get;
}

/** The store serve.ts (or a test) provided. Throws when nothing was provided, rather than opening one. */
export function providedStore(): Promise<Store> {
  const get = (globalThis as Slot)[SLOT];
  if (!get) throw new Error("ob-dashboard: no store provided (serve.ts calls provideStore before it serves)");
  return get();
}


const AUTH = Symbol.for("ob-dashboard.jasper");
type AuthSlot = { [AUTH]?: (checkSetup: boolean) => Promise<string> };

export function provideJasperDomain(load: (checkSetup: boolean) => Promise<string>) {
  (globalThis as AuthSlot)[AUTH] = load;
}

export async function jasperDomain(checkSetup = false) {
  return (await (globalThis as AuthSlot)[AUTH]?.(checkSetup)) ?? "";
}
