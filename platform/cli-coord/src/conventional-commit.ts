







import { readFileSync } from "node:fs";

const TYPES = ["feat", "fix", "docs", "chore", "refactor", "test", "perf", "build", "ci", "style", "revert"] as const;

const SUBJECT = new RegExp(`^(${TYPES.join("|")})\\(([^()\\s][^()]*)\\)!?: \\S`);



const PASS_THROUGH = /^(Merge |Revert "|fixup! |squash! |amend! )/;

export interface SubjectCheck {
  ok: boolean;
  subject: string;
  /** Why it was refused; empty when ok. */
  reason: string;
  /** A passing subject that still deserves a second look (OB-1700); empty when none. Never refuses. */
  warning: string;
}






const OB_ID_SCOPE = /^[a-z]+\(([^()]*\bob\s+\d+[^()]*)\)!?:/i;

function scopeWarning(subject: string): string {
  const m = subject.match(OB_ID_SCOPE);
  if (!m) return "";
  return (
    `the scope \`(${m[1]})\` names an internal item id, not the ref shown on the ticket (OB-1700): ` +
    "item ids and OB-<n> numbers are different sequences that collide. Scope the commit by the ticket's ref, " +
    "`(OB-1697)` / `(PS-12)`, unless the item has no ref."
  );
}

export function checkSubject(subject: string): SubjectCheck {
  const s = subject.replace(/\r?\n.*$/s, "");
  if (PASS_THROUGH.test(s)) return { ok: true, subject: s, reason: "", warning: "" };
  if (SUBJECT.test(s)) return { ok: true, subject: s, reason: "", warning: scopeWarning(s) };
  const reason = !s.trim()
    ? "the subject is empty"
    : !/^[a-z]+(\(|!|:)/.test(s)
      ? "it does not start with `<type>(<scope>):`"
      : !(TYPES as readonly string[]).includes(s.match(/^[a-z]+/)![0])
        ? `\`${s.match(/^[a-z]+/)![0]}\` is not a Conventional Commit type`
        : "it needs a scope and a subject, as in `<type>(<scope>): <subject>`";
  return { ok: false, subject: s, reason, warning: "" };
}

/** The first line of a commit message file that is not a `#` comment (what git calls the subject). */
function subjectOfMessage(message: string): string {
  return message.split("\n").find((l) => l.trim() !== "" && !l.startsWith("#")) ?? "";
}

function explain(c: SubjectCheck): string {
  return [
    `commit refused: "${c.subject}"`,
    `  ${c.reason}.`,
    `  Every commit is \`<type>(<scope>): <subject>\`, type one of ${TYPES.join(" ")} (add \`!\` for a breaking change).`,
    "  Ticket work is scoped by its ref, `(PS-12)` / `(OB-1697)` (the older `(ob N)` still passes but warns: it names an internal item id); an architect chart is `docs(chart): …`. Merge, Revert and fixup! subjects pass.",
  ].join("\n");
}

if (import.meta.main) {

  const file = process.argv[2];
  if (!file) {
    console.error("usage: conventional-commit.ts <commit-message-file>");
    process.exit(2);
  }
  const c = checkSubject(subjectOfMessage(readFileSync(file, "utf8")));
  if (!c.ok) {
    console.error(explain(c));
    process.exit(1);
  }
  if (c.warning) console.error(`commit-msg: warning: ${c.warning}`);
}
