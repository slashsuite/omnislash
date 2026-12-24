export function isRequestRef(value: string | undefined): value is string {
  return typeof value === "string" && /^(PRJ|TEST)-\d+(?:\/R[1-9]\d*)?$/.test(value);
}

export const intakeCommands = {
  intake: ["", "Show Intake checks, hold, overlap and budget"],
  "overlap-check": ["--revision N --checked YYYY-MM-DD --due YYYY-MM-DD", "Record the PM overlap check"],
  "overlap-match": ["<file.json> --revision N", "Add a match to the latest check"],
  budget: ["<text> --revision N", "Record the discovery budget"],
  popia: ["", "Show POPIA items and revisions"],
  "popia-mark": ["<item-id>... --revision N", "Set the discovery items"],
  "popia-record": ["<item-id> <file.json> --revision N --item-revision M", "Record evidence or an exemption reason"],
  "popia-sign": ["<item-id> cleared|not_applicable|adverse --revision N --item-revision M", "Decide a POPIA item"],
  "popia-reopen": ["<item-id> <reason> --revision N --item-revision M", "Reopen a decided item"],
  advance: ["--revision N", "Start discovery from Intake"],
  "send-back": ["<reason> --revision N", "Return Intake for correction"],
  reject: ["<reason> --revision N", "Reject the request"],
} as const;

export function isIntakeCommand(verb?: string): verb is keyof typeof intakeCommands {
  return !!verb && Object.hasOwn(intakeCommands, verb);
}
