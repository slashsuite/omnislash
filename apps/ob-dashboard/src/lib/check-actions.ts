import type { Check } from "../../../../platform/state-machine/src/release-checks.ts";

const roles = ["PM", "Architect", "Sponsor", "Business owner", "CEO", "IO", "Requester", "Evidence owner"] as const;
type Role = typeof roles[number];
export type CheckContext = { names?: Partial<Record<Role, string>>; preparationMissing?: boolean; hold?: boolean; noSponsor?: boolean };
type Area = "intake" | "scoping";
function action(role: Role, text: string) {
  return { role, text };
}

function next(area: Area, { id, gaps }: Check, context: CheckContext) {
  const only = (suffix: string) => gaps.length > 0 && gaps.every(g => g.endsWith(suffix));
  if ((area === "intake" && id === "discovery") || (area === "scoping" && id === "check-6")) {
    if (!context.preparationMissing && only(" needs IO clearance or a signed exemption"))
      return action("IO", "Clear the POPIA items or sign exemptions.");
    return action("PM", area === "intake" ? "Mark and complete the POPIA items needed for discovery." : "Complete the POPIA items.");
  }
  if (area === "intake") {
    switch (id) {
      case "sensitive": return context.hold ? action("IO", "Ask an administrator about the held text. No page can release this hold yet.") : action("Requester", "Complete the missing request.");
      case "overlap": return action("PM", "Review and record project overlap.");
      case "budget": return action(context.noSponsor ? "PM" : "Sponsor", "Record the discovery budget.");
    }
  } else {
    switch (id) {
      case "check-1": return action("PM", "Resolve gaps in questions, risks and sources.");
      case "check-2": return action("PM", gaps.includes("No scope items") ? "Add a scope item, then choose In or Out." : "Decide which items are in or out of scope.");
      case "check-3": return action("PM", gaps.includes("No requirements") ? "Add the first requirement." : "Add acceptance criteria.");
      case "check-4": return action("PM", gaps.includes("No requirements") ? "Add the first requirement." : "Complete coverage for each requirement.");
      case "check-5": {
        const limit = (g: string) => g.endsWith(" needs a numeric limit");
        const pm = "Missing PM signature", owner = "Missing business owner signature";
        if (!gaps.length || gaps.some(g => !limit(g) && g !== pm && g !== owner))
          return action("PM", "Define the measures and their units.");
        if (gaps.some(limit)) return action("Business owner", "Set the missing numeric limits.");
        if (gaps.includes(pm)) return action("PM", "Sign the measure definition.");
        return action("Business owner", "Sign the measure definition.");
      }
      case "check-7": return gaps.length && gaps.every(g => / needs (IO review|a reviewer)$/.test(g))
        ? action("IO", "Review the pack.") : action("PM", "Complete the pack and link its evidence.");
      case "check-8": return only(" needs IO approval")
        ? action("IO", "Approve the staff rules.") : action("PM", "Record the staff rule evidence.");
      case "check-9": return only("Missing fallback owner")
        ? action("Business owner", "Choose a fallback owner and ask an administrator to record the appointment.") : action("PM", "Record the fallback and incident plans.");
      case "check-10": return action("PM", "Record the conditions for each rollout step.");
      case "overlap": return action("PM", "Refresh the overlap review after the latest scope change.");
      case "recheck": return action("Evidence owner", "Reconfirm the evidence.");
      case "cost": return action("Architect", "Record the cost estimate.");
    }
  }
  return action("PM", "Review the outstanding check.");
}

export function checkActions(area: Area, checks: Check[], context: CheckContext = {}) {
  const rows = checks.map(check => ({ check, action: check.pass ? null : next(area, check, context) }));
  const open = rows.flatMap(row => row.action ? [row.action.role] : []);
  const groups = roles.flatMap(role => {
    const count = open.filter(r => r === role).length;
    return count ? [role + " " + count] : [];
  });
  const summary = open.length + (open.length === 1 ? " check open" : " checks open");
  return { rows, open, summary: groups.length ? summary + ": " + groups.join(", ") : summary };
}
