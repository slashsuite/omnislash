import { saveScopingPack, documentNotice, type PackInput } from "../../../../cli/src/scoping-pack.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

const denied = "Sign in as the assigned PM, IO or deputy IO.";
const messages = new Map([
  ["A known release is required.", "Check the pack item and reload Scoping."],
  ["Invalid pack target", "Check the pack item and reload Scoping."],
  ["Invalid pack fields", "Complete all fields. Use up to 2000 characters for the item, 300 per other value and 20 lines per list."],
  ["Stale pack revision", "This item changed. Reload Scoping before trying again."],
  ["Invalid sequence", "The next item changed. Reload Scoping before trying again."],
  ["Duplicate revision", "Change a field before saving a new version."],
  ["Requires independent unchecked revision", "Ask another person to check an unchecked version. Only the direct IO named in solo mode can check their own work."],
  ["Routed IO required", "Only a routed IO or deputy IO can check this item."],
  ["Decision role required", "Only a routed IO or deputy IO can check this item."],
  ["Assigned PM required", "Only the assigned PM can record this item."],
  ["Write owner required", "Only the assigned PM can record this item."],
  ["Active staff required", denied],
  ["not an active staff member", denied],
  ["Requires active unfrozen Scoping", "Editing requires active, unfrozen Scoping in the correct workspace. Reload to check access."],
  ["Incomplete pack links", "The linked requirement or test changed. Reload Scoping and choose it again."],
  ["Conflicting step condition", "The document has conflicting rollout conditions."],
  [documentNotice, documentNotice],
]);

export async function writePack(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: PackInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    await saveScopingPack(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    return { error: packMessage(error instanceof Error ? error.message : "") };
  }
}

export function packMessage(message: string) {
  if (message.startsWith("held for")) return "Input held for review. Nothing was saved.";
  if (message.startsWith("Looks like")) return "Remove sensitive information and save again.";
  const known = messages.get(message);
  if (known) return known;
  console.error("Unexpected failure saving Jasper document pack");
  return "Could not confirm the save. Reload Scoping before trying again.";
}
