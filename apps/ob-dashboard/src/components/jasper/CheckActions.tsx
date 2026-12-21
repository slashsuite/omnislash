import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import type { checkActions, CheckContext } from "../../lib/check-actions.ts";

export function CheckSummary({ summary }: { summary: string }) {
  return <p className="text-base">{summary}</p>;
}

export function CheckAction({ row, names }: {
  row: ReturnType<typeof checkActions>["rows"][number];
  names: CheckContext["names"];
}) {
  if (!row.action) return null;
  const { role, text } = row.action;
  const name = names?.[role];
  return <div id={"action-" + row.check.id} className="scroll-mt-16 mt-1 text-base [overflow-wrap:anywhere]">
    {row.check.gaps.map((gap, index) => gap === NOT_RECORDED ? null : <p key={index}>{gap}</p>)}
    <p>{text}</p>
    <p className="text-sm">Waiting on: {name ? name + " (" + role + ")" : role}</p>
  </div>;
}
