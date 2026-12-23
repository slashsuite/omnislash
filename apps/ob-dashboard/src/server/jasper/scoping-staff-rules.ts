import type { Store } from "../../../../cli/src/db/store.ts";
import { saveScopingStaffRule, type StaffRuleInput } from "../../../../cli/src/scoping-staff-rules.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

const denied = "Sign in as the assigned PM, IO or deputy IO.";
const messages = new Map([
  ["Invalid, restricted or stale staff record", "This rule changed, or you cannot do this step. Reload Scoping."],
  ["Stale staff rule", "This rule changed. Reload Scoping before trying again."],
  ["Invalid staff rule", "Check the staff rule and try again."],
  ["Invalid policy", "Enter 1 to 500 characters in each policy field."],
  ["Restricted Scoping", "Changes require active, unfrozen Scoping and no open hold."],
  ["Date already set", "The application end date can be set only once."],
  ["Record policy first", "Record the SR-4 policy first."],
  ["Invalid end date", "Choose a date after today in South Africa."],
  ["Decision role required", denied],
  ["not an active staff member", denied],
]);

export async function writeStaffRule(store: Store,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null, data: StaffRuleInput) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  try {
    await saveScopingStaffRule(store, staffDirectoryFor(store), session.person.personId, data);
    return { error: null };
  } catch (error) {
    return { error: staffRuleMessage(error instanceof Error ? error.message : "") };
  }
}

export function staffRuleMessage(message: string) {
  if (message.startsWith("held for")) return "Input held for review. Nothing was saved.";
  if (message.startsWith("Looks like")) return "Remove sensitive information and save again.";
  const known = messages.get(message);
  if (known) return known;
  console.error("Unexpected failure saving Jasper staff rule");
  return "Could not confirm the save. Reload Scoping before trying again.";
}
