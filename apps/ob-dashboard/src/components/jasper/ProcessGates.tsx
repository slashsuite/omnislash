import { Fragment, type ReactNode } from "react";
import type { Evidence } from "../../../../cli/src/current-process.ts";

const card = "space-y-3 rounded-lg border border-current/20 p-5 text-base [overflow-wrap:anywhere]";

function Gate({ number, title, rule, children }: {
  number: number;
  title: string;
  rule: string;
  children: ReactNode;
}) {
  return (
    <section className={card} aria-label={title}>
      <div className="flex items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-current/5 font-semibold">{number}</span>
        <div>
          <h2 className="text-xl font-semibold">{title}</h2>
          <p className="text-sm font-medium">Lead · {number === 4 ? "Data owner" : "Process owner"}</p>
        </div>
      </div>
      {children}
      <p className="border-t border-current/20 pt-3"><strong>Gate met when</strong> {rule}</p>
    </section>
  );
}

function Rows({ rows, none }: { rows: [string, string][][]; none?: string | undefined }) {
  if (!rows.length) return <p>{none ?? "Not recorded"}</p>;
  return (
    <ol className="divide-y divide-current/20">
      {rows.map((row, index) => (
        <li key={index} className="py-3 first:pt-0 last:pb-0">
          <dl className="grid gap-3 sm:grid-cols-3">
            {row.map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm font-medium">{label}</dt>
                <dd className="whitespace-pre-wrap">{value || "Not recorded"}</dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ol>
  );
}

function ProcessDiagram({ steps }: { steps: Evidence["steps"] }) {
  const lanes = [...new Set(steps.map(({ lane }) => lane))];
  const rows = steps.map(({ lane }) => lanes.indexOf(lane) + 1);
  return (
    <div role="region" aria-label="Process diagram" tabIndex={0}
      className="hidden isolate overflow-x-auto rounded-lg border border-current/20 lg:block">
      <div className="grid min-w-full"
        style={{ width: `calc(10rem + ${steps.length} * 13rem + ${steps.length - 1} * 3rem)`,
          gridTemplateColumns: `10rem repeat(${steps.length - 1}, minmax(13rem, 1fr) 3rem) minmax(13rem, 1fr)` }}>
        {lanes.map((lane, index) => (
          <Fragment key={lane}>
            <div aria-hidden="true" className="border-b border-current/15 bg-current/5"
              style={{ gridRow: index + 1, gridColumn: "1 / -1" }} />
            <strong className="sticky left-0 z-10 border-r border-b border-current/20 bg-white p-4 font-semibold"
              style={{ gridRow: index + 1, gridColumn: 1 }}>{lane || "Not recorded"}</strong>
          </Fragment>
        ))}
        {steps.map(({ lane, path, step }, index) => {
          const row = rows[index]!;
          const next = rows[index + 1];
          const column = 2 * index + 2;
          return (
            <Fragment key={index}>
              <article aria-label={lane || "Not recorded"}
                className="my-4 flex self-start items-start gap-2 rounded-lg border border-blue-400/60 bg-blue-500/10 p-3"
                style={{ gridRow: row, gridColumn: column }}>
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-blue-950 font-semibold text-blue-200">{index + 1}</span>
                <div className="min-w-0 space-y-2 whitespace-pre-wrap">
                  <p>{step || "Not recorded"}</p>
                  {path !== "Main" && <p className="w-fit rounded-md bg-teal-950 px-2 py-1 text-sm text-teal-200">Path: {path || "Not recorded"}</p>}
                </div>
              </article>
              {next !== undefined && (
                // Both ends meet the number badges, even when intervening rows grow.
                <div aria-hidden="true" className="relative translate-y-[2.75rem] text-blue-400"
                  style={{ height: row === next ? 0 : undefined, gridColumn: column + 1, gridRow: row === next ? row : `${Math.min(row, next)} / ${Math.max(row, next)}` }}>
                  <span className={`absolute left-0 w-1/2 border-t-2 ${row > next ? "bottom-0" : "top-0"}`} />
                  {row !== next && <span className="absolute inset-y-0 left-1/2 border-l-2" />}
                  <span className={`absolute right-0 w-1/2 border-t-2 ${row < next ? "bottom-0" : "top-0"}`}>
                    <span className="absolute -top-[5px] right-px size-2 rotate-45 border-t-2 border-r-2" />
                  </span>
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function ProcessWalk({ steps }: { steps: Evidence["steps"] }) {
  if (!steps.length) return <p>Not recorded</p>;
  return (
    <>
      {steps.length > 1 && <p className="text-sm">Arrows show recorded order only.</p>}
      {steps.length > 1 && <ProcessDiagram steps={steps} />}
      <ol aria-label="Recorded steps" role="list" className={steps.length > 1 ? "lg:hidden" : undefined}>
        {steps.map(({ lane, path, step }, index) => (
          <li key={index} className="relative flex items-start gap-3 pb-4 last:pb-0">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-blue-950 font-semibold text-blue-200 ring-1 ring-blue-400">
              {index + 1}
            </span>
            {index < steps.length - 1 && (
              <span aria-hidden="true" className="absolute bottom-1 left-4 top-9 w-px bg-blue-400">
                <span className="absolute bottom-0 left-1/2 size-2 -translate-x-1/2 rotate-45 border-b border-r border-blue-400" />
              </span>
            )}
            <div className="grid min-w-0 flex-1 items-center gap-2 rounded-lg bg-current/5 px-3 py-2 whitespace-pre-wrap sm:grid-cols-[1fr_1fr_2fr] sm:gap-4">
              <strong className="font-semibold"><span className="sr-only">Role: </span>{lane || "Not recorded"}</strong>
              <span className="max-w-full justify-self-start rounded-md bg-teal-950 px-2 py-1 text-sm text-teal-200">
                Path: {path || "Not recorded"}
              </span>
              <p><span className="sr-only">Step: </span>{step || "Not recorded"}</p>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

export function ProcessGates({ evidence, drafter }: { evidence: Evidence | null; drafter: string | null }) {
  if (!evidence) return (
    <section className={card}>
      <h2 className="text-xl font-semibold">Not drafted yet</h2>
      <p>{drafter ? drafter + " (PM)" : "The PM"} drafts this.</p>
    </section>
  );
  return (
    <div className="grid grid-cols-1 gap-3">
      <Gate number={1} title="Process walk" rule="at least one step is listed and every step has a role (lane), path and step description.">
        <ProcessWalk steps={evidence.steps} />
      </Gate>
      <Gate number={2} title="Exceptions" rule="all exceptions are listed or the PM confirms there are none.">
        <Rows none={evidence.noExceptions ? "No exceptions" : undefined}
          rows={evidence.exceptions.map(row => [["Exception", row.exception]])} />
      </Gate>
      <Gate number={3} title="Handoffs" rule="each handoff lists both sides or the PM confirms there are none.">
        <Rows none={evidence.noHandoffs ? "No handoffs" : undefined}
          rows={evidence.handoffs.map(row => [["Handoff today", row.today], ["New home", row.destination]])} />
      </Gate>
      <Gate number={4} title="Data map" rule="at least one field is listed and each field has a name, current location, true source, sensitivity and planned handling.">
        <Rows rows={evidence.fields.map(row => [
          ["Field name", row.name], ["Current location", row.location], ["True source", row.source],
          ["Sensitive", row.sensitive ? "Yes" : "No"], ["Planned handling", row.handling],
        ])} />
      </Gate>
    </div>
  );
}
