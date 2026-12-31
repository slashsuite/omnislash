import type { Store } from "./db/store.ts";
import { type PrivacyAnswer, saveProductPrivacy } from "./scoping-privacy.ts";
import { staffDirectoryFor } from "./staff-admin.ts";

export type PrivacyChange = { version: string; answer: PrivacyAnswer };
export type PrivacyInput = PrivacyChange & { initiative: string; release: string; workspace: "live" | "test" };

const denied = "Sign in as the assigned PM.";
const messages = new Map([
  ["Stale scoping revision", "This answer changed. Reload Scoping before trying again."],
  ["Duplicate scoping revision", "This answer is already saved."],
  ["Requires active unfrozen Scoping", "Editing requires active, unfrozen Scoping in the correct workspace. Reload to check access."],
  ["Assigned PM required", denied],
  ["Write owner required", denied],
  ["not an active staff member", denied],
  ["Invalid scoping target", "Reload Scoping and try again."],
  ["Invalid scoping input", "Supply only the product privacy answer."],
  ["Invalid privacy answer", "Choose Yes, No or Unsure."],
]);

export async function writePrivacy(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: PrivacyInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    await saveProductPrivacy(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("held for"))
      return { error: "Input held for review. Nothing was saved." };
    if (message.startsWith("Looks like")) return { error: "Remove sensitive information and save again." };
    const known = messages.get(message);
    if (known) return { error: known };
    console.error("Unexpected failure saving Jasper product privacy");
    return { error: "Could not confirm the save. Reload Scoping before trying again." };
  }
}
