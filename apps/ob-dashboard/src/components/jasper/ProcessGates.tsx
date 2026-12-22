import type { ReactNode } from "react";
import type { Evidence } from "../../../../cli/src/current-process.ts";

const card = "space-y-3 rounded-lg border border-slate-700 bg-slate-900 p-4 text-base [overflow-wrap:anywhere]";

function Gate({ number, title, rule, children }: {
  number: number;
  title: string;
  rule: string;
  children: ReactNode;
}) {
  return (
    <section className={card} aria-label={title}>
      <div className="flex items-center gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-800 font-semibold text-blue-300">{number}</span>
        <div>
          <h2 className="text-xl font-semibold">{title}</h2>
          <p className="text-sm font-medium">Lead · {number === 4 ? "Data owner" : "Process owner"}</p>
        </div>
      </div>
      {children}
      <p className="border-t border-slate-700 pt-3"><strong>Gate met when</strong> {rule}</p>
    </section>
  );
}

function Rows({ rows, none }: { rows: [string, string][][]; none?: string | undefined }) {
  if (!rows.length) return <p>{none ?? "Not recorded"}</p>;
  return (
    <ol className="divide-y divide-slate-700">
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

function ProcessWalk({ steps }: { steps: Evidence["steps"] }) {
  if (!steps.length) return <p>Not recorded</p>;
  return (
    <>
      <p className="text-sm text-slate-300">Arrows show recorded order only.</p>
      <ol aria-label="Recorded steps" role="list">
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
            <div className="grid min-w-0 flex-1 items-center gap-2 rounded-lg bg-slate-800 px-3 py-2 whitespace-pre-wrap sm:grid-cols-[1fr_1fr_2fr] sm:gap-4">
              <strong className="font-semibold"><span className="sr-only">Role: </span>{lane.trim() || "Not recorded"}</strong>
              <span className="max-w-full justify-self-start rounded-md bg-teal-950 px-2 py-1 text-sm text-teal-200">
                Path: {path.trim() || "Not recorded"}
              </span>
              <p><span className="sr-only">Step: </span>{step.trim() || "Not recorded"}</p>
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
