import { StatusPill } from "./StatusPill.tsx";
import { NOT_RECORDED } from "../../../../cli/src/release-facts.ts";
import { MeasureEditor, type MeasureActions } from "./MeasureEditor.tsx";
import { ScopingEditor, type Editor } from "./ScopingEditor.tsx";
import type { ReactNode } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

const STAGES = ["Intake", "Current process", "Scoping", "Scoped gate", "Steering", "Build and accept", "Live and review"];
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

export function ScopingPage({ view, editor, measures, notice }: { measures?: MeasureActions | undefined; view: ScopingView | null; editor?: Editor | undefined; notice?: string | undefined }) {
  if (!view) {
    return (
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
        <h1 className="text-2xl font-semibold">No release</h1>
      </main>
    );
  }
  const { header: h, checks } = view;
  const passing = checks.filter((c) => c.pass).length;
  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-base sm:px-6">
      <header className="space-y-3">
        <p className="text-neutral-600 dark:text-neutral-400">{`${h.initiative} · ${h.release} · ${h.business}`}</p>
        <h1 className="text-2xl font-semibold">{`${h.title}: ${h.stageName}`}</h1>
        <p>{`Stage ${h.stage} of 7 · ${h.state}`}</p>
        <ol aria-label="Stages" className="grid grid-cols-7 gap-1">
          {STAGES.map((name, n) => (
            <li
              key={name}
              title={name}
              aria-current={n + 1 === h.stage ? "step" : undefined}
              className={
                "h-2 rounded " +
                (n + 1 < h.stage ? "bg-neutral-500" : n + 1 === h.stage ? "bg-blue-600" : "bg-neutral-200 dark:bg-neutral-800")
              }
            >
              <span className="sr-only">{name}</span>
            </li>
          ))}
        </ol>
      </header>
      {notice && <p>{notice}</p>}
      {editor && <ScopingEditor key={h.initiative + h.release} {...editor} />}

      {view.measure && <Section title="Team measures">
        <MeasureEditor key={h.initiative + "/" + h.release + "/" + view.measure.revision} record={view.measure} actions={measures} active={h.stage===3 && h.state==="active"} />
      </Section>}
      <Section title="Freeze readiness">
        <ul className="space-y-2">
          {checks.map((c) => (
            <li key={c.id} data-check={c.id} className="rounded border border-neutral-200 p-3 dark:border-neutral-800">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="font-medium">{c.label}</span>
                <span className="ml-auto">
                  {c.pass ? <StatusPill tone="ok">Pass</StatusPill>
                    : c.gaps.includes(NOT_RECORDED) ? <StatusPill tone="todo">Not recorded</StatusPill>
                    : <StatusPill tone="hot">Fail</StatusPill>}
                </span>
              </div>
              {c.gaps.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-sm text-neutral-700 dark:text-neutral-300">
                  {c.gaps.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              )}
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
    </main>
  );
}
