import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import type { checkActions, CheckContext } from "../../lib/check-actions.ts";

export function CheckSummary({ summary }: { summary: string }) {
  return <p className="text-base">{summary}</p>;
}

export function CheckGaps({ gaps, list = false }: { gaps: string[]; list?: boolean }) {
  const recorded = gaps.filter(gap => gap !== NOT_RECORDED);
  if (!recorded.length) return null;
  const content = list
    ? <ul className="list-disc pl-6">{recorded.map((gap, index) => <li key={index}>{gap}</li>)}</ul>
    : recorded.map((gap, index) => <p key={index}>{gap}</p>);
  if (recorded.length <= 3) return <>{content}</>;
  return <details>
    <summary className="cursor-pointer">{recorded.length} gaps</summary>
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
