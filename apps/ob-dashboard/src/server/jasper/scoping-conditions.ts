import type { ConditionRow } from "../../../../cli/src/scoping-conditions.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { saveScopingConditions } from "../../../../cli/src/scoping-conditions.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

export type ConditionsChange = { expected: number; rows: ConditionRow[] };
export type ConditionsInput = ConditionsChange & { initiative: string; release: string; workspace: "live" | "test" };

const denied = "Sign in as the assigned PM.";
const messages = new Map([
  ["Stale scoping revision", "This plan changed. Reload Scoping before trying again."],
  ["Stale rollout conditions", "Pack conditions changed. Reload Scoping before trying again."],
  ["Pack unavailable", "Pack links are unavailable. Check the pack and reload Scoping."],
  ["Duplicate scoping revision", "This plan is already saved. Change a field before saving."],
  ["Requires active unfrozen Scoping", "Editing requires active, unfrozen Scoping in the correct workspace. Reload to check access."],
  ["Assigned PM required", denied],
  ["Write owner required", denied],
  ["not an active staff member", denied],
  ["Invalid rollout conditions", "Enter up to 300 plain text characters without leading or trailing spaces."],
]);

export async function writeConditions(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: ConditionsInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    await saveScopingConditions(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("held for"))
      return { error: "Input held for review. Nothing was saved." };
    if (message.startsWith("Looks like")) return { error: "Remove sensitive information and save again." };
    const known = messages.get(message);
    if (known) return { error: known };
    console.error("Unexpected failure saving Jasper scoping conditions");
    return { error: "Could not confirm the save. Reload Scoping before trying again." };
  }
}
