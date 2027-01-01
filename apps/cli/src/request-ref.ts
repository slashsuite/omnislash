export function isRequestRef(value: string | undefined): value is string {
  return typeof value === "string" && /^(PRJ|TEST)-\d+(?:\/R[1-9]\d*)?$/.test(value);
}

export const processCommands = {
  process: ["", "Show process evidence, revision and baseline version"],
  "process-save": ["<evidence.json> --revision N", "Save process and data map evidence (first revision 0)"],
  "process-validate": ["process|data --revision N", "Validate the process or data map"],
  sr1: ["record|approve --version V", "Record or approve the staff record rule"],
  "baseline-collect": ["--version V", "Start baseline collection (Live requires a South African calendar for this year)"],
  "baseline-totals": ["<file.json> --version V", "Record measured team totals or an Estimate from Owner estimate"],
  "baseline-sign": ["--version V", "Sign the baseline as PM"],
} as const;

export const scopingCommands = {
  scoping: ["", "Show Scoping checks, gaps, records and write versions"],
  measure: ["define|limits <file.json> --version T | sign --version T", "Define measures, set limits or sign the current revision"],
  plan: ["fallback|incident <file.json> --version T", "Save the fallback or incident plan"],
  conditions: ["<file.json> --version T", "Save rollout conditions for each step"],
  item: ["add|set <file.json> --version T", "Add or edit a Scoping planning item as the assigned PM"],
  pack: ["record|check <file.json> --version T", "Record or check a Scoping claim or purpose"],
  "staff-rule": ["record|date|approve|unused|delete <file.json> --version T", "Manage SR-4 or confirm SR-1 copy deletion"],
  "pm-overlap": ["<file.json> --version T", "Confirm Scoping overlap with confirmed and dueOn (YYYY-MM-DD)"],
  cost: ["<file.json> --version T", "Save the cost estimate in the estimate field"],
} as const;

export const intakeCommands = {
  ...scopingCommands,
  solo: ["on <email> <reason> | off <reason>", "CEO enables or ends solo mode for a project"],
  intake: ["", "Show Intake checks, hold, overlap and budget"],
  discovery: ["", "Read discovery privacy history and save controls"],
  "discovery-save": ["<file.json>", "Record or withdraw a discovery privacy answer"],
  "overlap-check": ["--revision N --checked YYYY-MM-DD --due YYYY-MM-DD", "Record the PM overlap check"],
  "overlap-match": ["<file.json> --revision N", "Add a match to the latest check"],
  budget: ["<text> --revision N", "Record the discovery budget"],
  popia: ["", "Show POPIA items and revisions"],
  "popia-mark": ["<item-id>... --revision N", "Set the discovery items"],
  "popia-record": ["<item-id> <file.json> --revision N --item-revision M", "Record evidence or an exemption reason"],
  "popia-sign": ["<item-id> cleared|not_applicable|adverse --revision N --item-revision M", "Decide a POPIA item"],
  "popia-reopen": ["<item-id> <reason> --revision N --item-revision M", "Reopen a decided item"],
  advance: ["--revision N | --version V", "Start discovery or agree the baseline and enter Scoping"],
  ...processCommands,
  "send-back": ["<reason> --revision N", "Return Intake for correction"],
  reject: ["<reason> --revision N", "Reject the request"],
} as const;

export function isIntakeCommand(verb?: string): verb is keyof typeof intakeCommands {
  return !!verb && Object.hasOwn(intakeCommands, verb);
}
