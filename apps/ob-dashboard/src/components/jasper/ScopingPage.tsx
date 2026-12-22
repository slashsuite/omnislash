import { Tabs } from "@slashsuite/ui-react";
import { CheckDeadline, type DeadlineView } from "./CheckDeadline.tsx";
import { ScopingOverlap, type SaveOverlap } from "./ScopingOverlap.tsx";
import { ScopingWork } from "./ScopingWorkViews.tsx";
import { CheckAction, CheckSummary } from "./CheckActions.tsx";
import { checkActions, type CheckContext } from "../../lib/check-actions.ts";
import { ScopingCost, type SaveCost } from "./ScopingCost.tsx";
import { ScopingConditions, type SaveConditions } from "./ScopingConditions.tsx";
import { ScopingPlans, type SavePlan } from "./ScopingPlans.tsx";
import { StatusPill } from "./StatusPill.tsx";
import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import { MeasureEditor, type MeasureActions } from "./MeasureEditor.tsx";
import type { Editor } from "./ScopingEditor.tsx";
import type { ReactNode } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

import { ScopingRegisters, registers, labels, type Register } from "./ScopingRegisters.tsx";

export const sections = ["checks", "measures", "work", "overlap", "cost", "conditions", "plans"] as const;
export type ReadinessSection = typeof sections[number];

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = "scoping-" + title.toLowerCase().replace(/[^a-z]+/g, "-");
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function ScopingPage({ register = "readiness", onRegister, section, onSection, checkContext, view, editor, measures, notice, savePlan, saveCost, saveOverlap, saveConditions }: { section?: ReadinessSection | undefined; onSection?: (next: ReadinessSection) => void; register?: Register; onRegister?: (next: Register) => void; saveConditions?: SaveConditions | undefined; saveOverlap?: SaveOverlap | undefined; saveCost?: SaveCost | undefined; checkContext?: CheckContext | undefined; savePlan?: SavePlan | undefined; measures?: MeasureActions | undefined; view: (ScopingView & DeadlineView) | null; editor?: Editor | undefined; notice?: string | undefined }) {
  if (!view) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">No release</h1>
      </div>
    );
  }
  const { header: h, checks } = view;
  const actions = checkActions("scoping", checks, checkContext);
  const passing = checks.filter((c) => c.pass).length;
  const tabs: { value: ReadinessSection; label: string; count?: number; panel: ReactNode }[] = [
    {
      value: "checks",
      label: "Checks",
      panel: (
        <Section title="Freeze readiness">
          <ul className="grid gap-2 xl:grid-cols-3">
            {actions.rows.map(({ check: c, action }) => (
              <li key={c.id} data-check={c.id} className="min-w-0 rounded-lg border border-current/20 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <span className="font-medium">{c.label}</span>
                  <span className="ml-auto">
                    {c.pass ? <StatusPill tone="ok">Pass</StatusPill>
                      : c.gaps.includes(NOT_RECORDED) ? <StatusPill tone="todo">Not recorded</StatusPill>
                      : <StatusPill tone="hot">Fail</StatusPill>}
                  </span>
                </div>
                <CheckDeadline deadlines={view.deadlines} check={c} />
                <CheckAction row={{ check: c, action }} names={checkContext?.names} />
              </li>
            ))}
          </ul>
          <div className="space-y-2 pt-2">
            <button
              type="button"
              disabled
              className="cursor-not-allowed rounded bg-neutral-300 px-4 py-2 font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
            >
              Freeze the package
            </button>
            <p>{`${passing} of ${checks.length} checks pass. Freezing is not available yet.`}</p>
          </div>
        </Section>
      ),
    },
  ];
  if (view.measure) tabs.push({
    value: "measures",
    label: "Team measures",
    panel: <Section title="Team measures">
        <MeasureEditor key={h.initiative + "/" + h.release + "/" + view.measure.revision} record={view.measure} actions={measures} active={h.stage===3 && h.state==="active"} />
      </Section>,
  });
  tabs.push({
    value: "work",
    label: "Release work",
    count: [...view.questions, ...view.risks].filter(item => item.open).length,
    panel: register === "readiness" && <ScopingWork key={h.initiative + "/" + h.release} view={view} />,
  });
  if (view.overlap) tabs.push({
    value: "overlap",
    label: "PM overlap",
    panel: <ScopingOverlap key={[h.initiative, h.release, view.overlap.expected, view.overlap.fingerprint].join("/")}
        review={view.overlap} save={saveOverlap} />,
  });
  if (view.cost) tabs.push({
    value: "cost",
    label: "Cost estimate",
    panel: <ScopingCost key={"cost/" + h.initiative + "/" + h.release} cost={view.cost} save={saveCost} />,
  });
  if (view.conditions) tabs.push({
    value: "conditions",
    label: "Rollout conditions",
    panel: <ScopingConditions key={"conditions/" + h.initiative + "/" + h.release} conditions={view.conditions} save={saveConditions} />,
  });
  if (view.plans) tabs.push({
    value: "plans",
    label: "Plans",
    panel: <div className="space-y-6 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
        <ScopingPlans key={h.initiative + "/" + h.release} plans={view.plans} save={savePlan} />
      </div>,
  });
  const current = tabs.find(tab => tab.value === section)?.value ?? "checks";
  return (
    <div className="space-y-6">
      <nav aria-label="Scoping registers" className="flex flex-wrap gap-1.5">
        {registers.map(key => <button key={key} aria-pressed={key === register}
          className="rounded-full border border-current/20 px-2.5 py-2 text-base aria-pressed:bg-neutral-900 aria-pressed:text-white dark:aria-pressed:bg-neutral-100 dark:aria-pressed:text-neutral-900"
          onClick={() => onRegister?.(key)}>
          {key === "signoffs" ? "Sign-off" : labels[key]} {key === "readiness" ? passing + "/" + checks.length : key === "scope" ? view.scopeCounts.total : view[key === "acceptance" ? "criteria" : key].length}
        </button>)}
      </nav>
      {notice && <p>{notice}</p>}
      <div hidden={register !== "readiness"} className="space-y-4">
        <CheckSummary summary={actions.summary} />
        <Tabs label="Readiness sections" value={current} onChange={next => onSection?.(next as ReadinessSection)} items={tabs} />
      </div>
      <div hidden={register === "readiness" && current !== "checks"} className="space-y-6">
        <ScopingRegisters key={h.initiative + "/" + h.release} register={register} view={view} editor={editor} />
      </div>
    </div>
  );
}
