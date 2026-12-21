import type { Store } from "../../../../cli/src/db/store.ts";
import { saveScopingOverlap } from "../../../../cli/src/scoping-overlap.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

export type OverlapChange = { expected: number | null; fingerprint: string; confirmed: boolean; dueOn: string };
export type OverlapInput = OverlapChange & { initiative: string; release: string; workspace: "live" | "test" };

const denied = "Sign in as the assigned PM.";
export async function writeOverlap(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: OverlapInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    await saveScopingOverlap(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (["PM required", "Write owner required", "not an active staff member"].includes(message)) return { error: denied };
    if (message.startsWith("due must") || message === "Due before check") return { error: "Choose today or later (UTC)." };
    if (message === "Stale review") return { error: "Scope or review changed. Reload Scoping and review again." };
    return { error: "Could not confirm the save. Reload Scoping to check access and workspace." };
  }
}
