type Staff = { companyRoles: string[]; roles: string[] } | null;

const company: [string, string][] = [
  ["ceo", "CEO"],
  ["io", "Information Officer"],
  ["pm", "Project Manager"],
  ["architect", "Architect"],
  ["steering_chair", "Steering chair"],
  ["steering_recorder", "Steering recorder"],
  ["on_call", "On-call engineer"],
];

/** The line that tells a signed-in person which staff roles they hold. */
export function roleLine(staff: Staff) {
  if (!staff) return "No staff roles.";
  const labels = company.filter(([id]) => staff.companyRoles.includes(id)).map(([, label]) => label);
  if (staff.roles.includes("deputy_io")) labels.push("Deputy Information Officer");
  if (!labels.length) return "No staff roles.";
  return `${labels.length === 1 ? "Role" : "Roles"}: ${labels.join(", ")}`;
}
