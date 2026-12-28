import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import type { Check } from "../../../../../platform/state-machine/src/release-checks.ts";
import type { CheckContext, checkActions } from "../../lib/check-actions.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";
import { CheckGaps } from "./CheckActions.tsx";
import { CheckDeadline, type DeadlineView } from "./CheckDeadline.tsx";
import type { ReadinessSection } from "./ScopingPage.tsx";
import type { Register } from "./ScopingRegisters.tsx";
import { StatusPill } from "./StatusPill.tsx";

export type Place = { register: Register } | { section: ReadinessSection };

/** Where a check is fixed, or undefined when this page has no such place or the gaps do not say. */
function placeFor({ id, gaps }: Check, view: ScopingView): Place | undefined {
  const names = (items: { key: string }[]) => items.some(item => gaps.some(gap => gap.startsWith(item.key + " ")));
  switch (id) {
    case "check-1": return names(view.questions) ? { register: "questions" } : names(view.risks) ? { register: "risks" } : undefined;
    case "check-2": return { register: "scope" };
    case "check-3": return { register: gaps.includes("No requirements") ? "requirements" : "acceptance" };
    case "check-4": return { register: "requirements" };
    case "check-5": return view.measure && { section: "measures" };
    case "check-7": return view.pack && { section: "pack" };
    case "check-8": return view.staffRules && { section: "staff" };
    case "check-9": return view.plans && { section: "plans" };
    case "check-10": return view.conditions && { section: "conditions" };
    case "overlap": return view.overlap && { section: "overlap" };
    case "cost": return view.cost && { section: "cost" };
  }
  return undefined;
}

export function ReadinessChecks({ rows, view, names, go }: {
  rows: ReturnType<typeof checkActions>["rows"];
  view: ScopingView & DeadlineView;
  names: CheckContext["names"];
  go: (place: Place) => void;
}) {
  return <ul className="grid gap-2 has-[details[open]]:items-start xl:grid-cols-3">
    {rows.map(({ check, action }) => {
      const empty = check.id === "check-1" && check.pass && !view.questions.length && !view.risks.length;
      const place = action && !(check.id === "check-9" && action.role === "Business owner") && placeFor(check, view);
      const name = action && names?.[action.role];
      return <li key={check.id} data-check={check.id} id={action ? "action-" + check.id : undefined}
        className="min-w-0 scroll-mt-16 space-y-1 rounded-lg border border-current/20 px-3 py-2 text-base wrap-anywhere">
        <div className="flex items-start justify-between gap-2">
          <span className="font-medium">{check.label}</span>
          {check.pass ? <StatusPill tone="ok">{empty ? "None recorded" : "Pass"}</StatusPill>
            : check.gaps.includes(NOT_RECORDED) ? <StatusPill tone="todo">Not recorded</StatusPill>
            : <StatusPill tone="wait">Pending</StatusPill>}
        </div>
        {empty && <p>No questions or risks are recorded.</p>}
        {action && <>
          {check.id === "check-6" ? <a className="inline-flex min-h-11 items-center underline"
            href={`/projects/releases/${view.header.initiative}/${view.header.release}/popia`}>{action.text}</a>
            : place ? <button type="button" className="min-h-11 text-left underline underline-offset-4" onClick={() => go(place)}>{action.text}</button>
            : <p>{action.text}</p>}
          <p className="text-sm">Waiting on: {name ? name + " (" + action.role + ")" : action.role}</p>
        </>}
        <div className="flex flex-wrap items-start gap-x-4 gap-y-1 [&_details[open]]:basis-full">
          <CheckGaps gaps={check.gaps} inline={0} />
          <CheckDeadline deadlines={view.deadlines} check={check} className="" />
        </div>
      </li>;
    })}
  </ul>;
}
