import type { Store } from "../../../../cli/src/db/store.ts";
import { saveScopingPlan } from "../../../../cli/src/scoping-plans.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

export type PlanChange = { kind: "fallback" | "incident"; expected: number; plan: Record<string, string> };
export type PlanInput = PlanChange & { initiative: string; release: string; workspace: "live" | "test" };

const denied = "Sign in as the assigned PM for this release.";
const messages = new Map([
  ["Stale scoping revision", "This plan changed. Reload Scoping before trying again."],
  ["Duplicate scoping revision", "This plan is already saved. Change a field before saving."],
  ["Appointed fallback owner required", "The business owner must appoint the fallback owner. Enter their canonical email."],
  ["Requires active unfrozen Scoping", "Editing requires active, unfrozen Scoping in the correct workspace. Reload to check access."],
  ["Assigned PM required", denied],
  ["Write owner required", denied],
  ["not an active staff member", denied],
  ["Invalid scoping plan", "Complete all fields and remove leading or trailing spaces."],
]);

export async function writePlan(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: PlanInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    const { initiative, release, workspace, kind, expected, plan } = data;
    await saveScopingPlan(store, staffDirectoryFor(store), session.person.personId,
      { initiative, release, workspace, kind, expected, plan });
    return { error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("held for"))
      return { error: "Input held for review. Nothing was saved." };
    if (message.startsWith("Looks like")) return { error: "Remove sensitive information and save again." };
    const known = messages.get(message);
    if (known) return { error: known };
    console.error("Unexpected failure saving Jasper scoping plans");
    return { error: "Could not confirm the save. Reload Scoping before trying again." };
  }
}
