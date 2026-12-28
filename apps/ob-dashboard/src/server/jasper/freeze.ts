import type { Store } from "../../../../cli/src/db/store.ts";
import { freezeDenied, freezeRelease, FreezeRefusal, type FreezeInput } from "../../../../cli/src/package-snapshot.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

export { freezeRelease, type FreezeInput };

export async function writeFreeze(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: FreezeInput) {
  if (!session?.person.staff || session.smoke) return { error: freezeDenied };
  try {
    await freezeRelease(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    if (error instanceof FreezeRefusal) return { error: error.message };
    if (error instanceof Error && ["Decision role required", "not an active staff member"].includes(error.message))
      return { error: freezeDenied };
    return { error: "Could not confirm the freeze. Reload Scoping before trying again." };
  }
}
