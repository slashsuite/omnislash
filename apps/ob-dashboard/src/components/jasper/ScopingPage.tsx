import { ScopingOverlap, type SaveOverlap } from "./ScopingOverlap.tsx";
import { CheckAction, CheckSummary } from "./CheckActions.tsx";
import { checkActions, type CheckContext } from "../../lib/check-actions.ts";
import { ScopingCost, type SaveCost } from "./ScopingCost.tsx";
import { ScopingConditions, type SaveConditions } from "./ScopingConditions.tsx";
import { ScopingPlans, type SavePlan } from "./ScopingPlans.tsx";
import { StatusPill } from "./StatusPill.tsx";
import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import { MeasureEditor, type MeasureActions } from "./MeasureEditor.tsx";
import { ScopingEditor, type Editor } from "./ScopingEditor.tsx";
import type { ReactNode } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

const DECISION = { cleared: "Cleared", not_applicable: "Not applicable", adverse: "Adverse", open: "Open" } as const;

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = "scoping-" + title.toLowerCase().replace(/[^a-z]+/g, "-");
  return (
    <section aria-labelledby={id} className="space-y-3 border-t border-neutral-200 pt-6 dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Empty({ what }: { what: string }) {
  return <p className="text-neutral-600 dark:text-neutral-400">{`No ${what} yet.`}</p>;
}

function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">{children}</ul>;
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap gap-x-3 gap-y-1 py-2">
      <span className="font-mono font-semibold">{name}</span>
      {children}
    </li>
  );
}

function Issues({ items, what }: { items: ScopingView["questions"]; what: string }) {
  if (!items.length) return <Empty what={what} />;
  return (
    <Rows>
      {items.map((x) => (
        <Row key={x.key} name={x.key}>
          <span className="min-w-0 flex-1">{x.title}</span>
          <span>{[x.open ? "Open" : "Done", x.blocking ? "blocking" : "", x.owner ?? "no owner", x.due ? "due " + x.due : ""].filter(Boolean).join(" · ")}</span>
        </Row>
      ))}
    </Rows>
  );
}

export function ScopingPage({ checkContext, view, editor, measures, notice, savePlan, saveCost, saveOverlap, saveConditions }: { saveConditions?: SaveConditions | undefined; saveOverlap?: SaveOverlap | undefined; saveCost?: SaveCost | undefined; checkContext?: CheckContext | undefined; savePlan?: SavePlan | undefined; measures?: MeasureActions | undefined; view: ScopingView | null; editor?: Editor | undefined; notice?: string | undefined }) {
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
  return (
    <div className="space-y-6">
      {notice && <p>{notice}</p>}
      {editor && <ScopingEditor key={h.initiative + h.release} {...editor} />}

      {view.measure && <Section title="Team measures">
        <MeasureEditor key={h.initiative + "/" + h.release + "/" + view.measure.revision} record={view.measure} actions={measures} active={h.stage===3 && h.state==="active"} />
      </Section>}
      <Section title="Freeze readiness">
        <CheckSummary summary={actions.summary} />
        <ul className="space-y-2">
          {actions.rows.map(({ check: c, action }) => (
            <li key={c.id} data-check={c.id} className="rounded border border-neutral-200 p-3 dark:border-neutral-800">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="font-medium">{c.label}</span>
                <span className="ml-auto">
                  {c.pass ? <StatusPill tone="ok">Pass</StatusPill>
                    : c.gaps.includes(NOT_RECORDED) ? <StatusPill tone="todo">Not recorded</StatusPill>
                    : <StatusPill tone="hot">Fail</StatusPill>}
                </span>
              </div>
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
          <p>{`${passing} of ${checks.length} checks pass. The button opens when every check passes.`}</p>
        </div>
      </Section>

      {view.overlap && <ScopingOverlap key={[h.initiative, h.release, view.overlap.expected, view.overlap.fingerprint].join("/")}
        review={view.overlap} save={saveOverlap} />}
      {view.cost && <ScopingCost key={"cost/" + h.initiative + "/" + h.release} cost={view.cost} save={saveCost} />}
      {view.conditions && <ScopingConditions key={"conditions/" + h.initiative + "/" + h.release} conditions={view.conditions} save={saveConditions} />}
      {view.plans && <ScopingPlans key={h.initiative + "/" + h.release} plans={view.plans} save={savePlan} />}

      <Section
        title="Scope"
        aside={
          <span>
            {`${view.scopeCounts.in} In · ${view.scopeCounts.out} Out`}
            {view.scopeCounts.showing && ` · ${view.scopeCounts.showing}`}
          </span>
        }
      >
        {view.scope.length ? (
          <Rows>
            {view.scope.map((x) => (
              <Row key={x.key} name={x.key}>
                <span className="min-w-0 flex-1">{x.title}</span>
                <span>{x.scopeState === "in" ? "In" : x.scopeState === "out" ? "Out" : "Not decided"}</span>
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty what="scope items" />
        )}
      </Section>

      <Section
        title="Requirements and coverage"
        aside={
          <span className="ml-auto">
            {view.coverage === "draft" ? <StatusPill tone="wait">Draft</StatusPill> : <StatusPill tone="ok">Complete</StatusPill>}
          </span>
        }
      >
        {view.requirements.length ? (
          <Rows>
            {view.requirements.map((x) => {
              const tests = view.criteria.filter((c) => c.covers.includes(x.key)).map((c) => c.key);
              return (
                <Row key={x.key} name={x.key}>
                  <span className="min-w-0 flex-1">{x.title}</span>
                  <span>
                    {[x.priority, x.scopeKey ?? "no scope", x.owner ?? "no owner", x.step === undefined ? "no step" : "step " + x.step, tests.length ? "tests " + tests.join(", ") : "no test"].join(" · ")}
                  </span>
                </Row>
              );
            })}
          </Rows>
        ) : (
          <Empty what="requirements" />
        )}
      </Section>

      <Section title="Acceptance criteria">
        {view.criteria.length ? (
          <Rows>
            {view.criteria.map((x) => (
              <Row key={x.key} name={x.key}>
                <span className="min-w-0 flex-1">{x.title}</span>
                <span>{x.covers.length ? "covers " + x.covers.join(", ") : "covers nothing"}</span>
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty what="acceptance criteria" />
        )}
      </Section>

      <Section title="Questions">
        <Issues items={view.questions} what="questions" />
      </Section>

      <Section title="Risks">
        <Issues items={view.risks} what="risks" />
      </Section>

      <Section title="POPIA">
        {view.popia.length ? (
          <Rows>
            {view.popia.map((x) => (
              <Row key={x.key} name={x.key}>
                <span className="min-w-0 flex-1">{DECISION[x.decision]}</span>
                {x.discovery && <span>Discovery</span>}
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty what="POPIA checklist" />
        )}
      </Section>
    </div>
  );
}
