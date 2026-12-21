import type { Store } from "../../../../cli/src/db/store.ts";
import type { StaffDirectory } from "../../../../cli/src/staff.ts";
import { saveScoping, type ScopingInput } from "../../../../cli/src/scoping-plan.ts";

export type SaveResult = { error?: string; stale?: boolean };

export async function scopingWrite(s: Store, directory: StaffDirectory,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null,
  data: ScopingInput): Promise<SaveResult> {
  if (!session?.person.staff || session.smoke) return { error: "Sign in as the assigned PM." };
  try {
    await saveScoping(s, directory, session.person.personId, data);
    return {};
  } catch (error) {
    // Plan validation errors can include submitted text. Only return fixed messages.
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("held for")) return { error: "Input held for review. Nothing was saved." };
    if (message.startsWith("This record changed") || message.includes("changed since you read"))
      return { error: "This record changed. Reload Scoping before editing again.", stale: true };
    if (message.startsWith("Choose a linked")) return { error: "Choose a linked record from this release." };
    return { error: "Could not save. Check the fields and reload to confirm you can still edit.", stale: true };
  }
}
