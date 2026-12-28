type Facts = { hold: boolean; corrections: string[]; process: unknown; data: unknown };

/** The Projects list and Current process share the next step of an active release. */
export function processNext(record: Facts, baseline: { next: string }) {
  if (record.hold) return "Information officer to ask an administrator about the hold";
  if (record.corrections.length) return "PM to complete the evidence";
  if (!record.process && !record.data) return "Process owner and data owner to validate";
  if (!record.process) return "Process owner to validate";
  return record.data ? baseline.next : "Data owner to validate";
}

/** Only show a role when the step names one. */
export function processAction(next: string) {
  const [, role, text] = /^(PM|Information officer|PM and information officer|Owners|Process owner|Data owner|Process owner and data owner|Business owner) to (.+)$/.exec(next) ?? [];
  return role && text
    ? { role: role.replace(/information officer/i, "IO"), text: text[0]!.toUpperCase() + text.slice(1) + "." }
    : null;
}
