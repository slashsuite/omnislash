import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import type { checkActions, CheckContext } from "../../lib/check-actions.ts";

export function CheckSummary({ summary }: { summary: string }) {
  return <p className="text-base">{summary}</p>;
}

/** One line for each repeated gap, with the records it applies to: "Has no owner (2): F1, F2". */
function grouped(gaps: string[]) {
  const groups = new Map<string, string[]>();
  for (const gap of gaps) {
    const [, key, text] = /^(\S*\d\S*) (.+)$/.exec(gap) ?? [];
    if (key && text) groups.set(text, [...groups.get(text) ?? [], key]);
    else groups.set(gap, []);
  }
  return [...groups].map(([text, keys]) => keys.length > 1
    ? `${text[0]!.toUpperCase()}${text.slice(1)} (${keys.length}): ${keys.join(", ")}`
    : [...keys, text].join(" "));
}

export function CheckGaps({ gaps, list = false, inline = 3 }: { gaps: string[]; list?: boolean; inline?: number }) {
  const recorded = gaps.filter(gap => gap !== NOT_RECORDED);
  if (!recorded.length) return null;
  const lines = recorded.length > 3 ? grouped(recorded) : recorded;
  const content = list
    ? <ul className="list-disc pl-6">{lines.map((gap, index) => <li key={index}>{gap}</li>)}</ul>
    : lines.map((gap, index) => <p key={index}>{gap}</p>);
  if (recorded.length <= inline) return <>{content}</>;
  return <details>
    <summary className="min-h-11 cursor-pointer">{recorded.length} {recorded.length === 1 ? "gap" : "gaps"}</summary>
    {content}
  </details>;
}

export function CheckAction({ row, names }: {
  row: ReturnType<typeof checkActions>["rows"][number];
  names: CheckContext["names"];
}) {
  if (!row.action) return null;
  const { role, text } = row.action;
  const name = names?.[role];
  return <div id={"action-" + row.check.id} className="scroll-mt-16 mt-1 text-base [overflow-wrap:anywhere]">
    <CheckGaps gaps={row.check.gaps} />
    <p>{text}</p>
    <p className="text-sm">Waiting on: {name ? name + " (" + role + ")" : role}</p>
  </div>;
}
