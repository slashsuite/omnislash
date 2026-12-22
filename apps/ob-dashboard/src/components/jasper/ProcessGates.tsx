import { Fragment, useState, type ReactNode } from "react";
import type { Evidence } from "../../../../cli/src/current-process.ts";

const card = "space-y-3 rounded-lg border border-current/20 p-5 text-base [overflow-wrap:anywhere]";

function Gate({ number, title, rule, children }: {
  number: number;
  title: string;
  rule: string;
  children: ReactNode;
}) {
  return (
    <section className={`${card} scroll-mt-20`} aria-label={title} id={number === 4 ? "data-map" : undefined} tabIndex={number === 4 ? -1 : undefined}>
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

type Field = Evidence["fields"][number];
const control = "min-h-11 min-w-0 rounded-lg border border-current/25 px-2 py-2 text-left text-base";
const handlingOf = ({ handling }: Field) =>
  handling.includes(". ") || handling.length > 48 ? null : handling.replace(/\.+$/, "") || "Not recorded";
const dimensions = [
  { key: "role", label: "Role", all: "All roles" },
  { key: "flowStep", label: "Flow step", all: "All flow steps" },
] as const;
type Dimension = typeof dimensions[number];

function FieldRows({ fields, visible }: { fields: Field[]; visible: Dimension[] }) {
  if (!fields.length) return <p>Not recorded</p>;
  const columns = [
    "lg:grid-cols-[3fr_4fr_3fr_3fr_5rem]",
    "lg:grid-cols-[3fr_4fr_3fr_3fr_3fr_5rem]",
    "lg:grid-cols-[3fr_4fr_3fr_3fr_3fr_3fr_5rem]",
  ][visible.length];
  const cells = [
    { key: "name", label: "Field name", place: "max-lg:col-span-2 max-lg:font-semibold" },
    { key: "handling", label: "Planned handling", place: "max-lg:col-span-2" },
    ...visible.map(({ key, label }) => ({ key, label, place: "" })),
    { key: "location", label: "Current location", place: "" },
    { key: "source", label: "True source", place: "" },
    { key: "sensitive", label: "Sensitive", place: "max-lg:flex max-lg:items-baseline max-lg:gap-2" },
  ] as const;
  return (
    <div>
      <div aria-hidden="true" className={`sticky top-(--app-header) z-5 hidden gap-3 border-b border-current/20 bg-white py-2 text-sm font-medium lg:grid ${columns}`}>
        {cells.map(({ label }) => <span key={label}>{label}</span>)}
      </div>
      <ol className="divide-y divide-current/20">
        {fields.map((field, index) => (
          <li key={index} className="py-3 lg:py-2">
            <dl className={`grid grid-cols-2 gap-x-3 gap-y-1 ${columns}`}>
              {cells.map(({ key, label, place }) => (
                <div key={key} className={`min-w-0 ${place}`}>
                  <dt className={`text-sm font-medium ${key === "name" ? "sr-only" : "lg:sr-only"}`}>{label}</dt>
                  <dd className="whitespace-pre-wrap">{key === "sensitive" ? (field.sensitive ? "Yes" : "No") : field[key] || "Not recorded"}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ol>
    </div>
  );
}

function DataMap({ fields }: { fields: Field[] }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState({ role: "", flowStep: "" });
  const [sensitiveOnly, setSensitiveOnly] = useState(false);
  const [filter, setFilter] = useState("");
  const visible = dimensions.filter(({ key }) => fields.some(field => field[key]));
  if (fields.length <= 10) return <FieldRows fields={fields} visible={visible} />;
  const sensitive = fields.filter(field => field.sensitive).length;
  const handling = new Map<string, number>();
  for (const field of fields) {
    const label = handlingOf(field);
    if (!label) continue;
    handling.set(label, (handling.get(label) ?? 0) + 1);
  }
  const labels = handling.size <= 8 ? [...handling].sort((a, b) => b[1] - a[1]) : [];
  const words = query.trim().toLowerCase();
  const shown = fields.filter(field =>
    (!sensitiveOnly || field.sensitive) &&
    (!filter || filter === handlingOf(field)) &&
    visible.every(({ key }) => !selected[key] || selected[key] === (field[key] || "Not recorded")) &&
    [field.name, field.location, field.source, field.handling, ...visible.map(({ key }) => field[key])]
      .map(value => value || "Not recorded").join(" ").toLowerCase().includes(words));
  const button = `${control} shrink-0 cursor-pointer aria-pressed:bg-current/10 aria-pressed:font-semibold`;
  return (
    <details className="open:space-y-2">
      <summary className="cursor-pointer">{fields.length} fields, {sensitive} sensitive</summary>
      <div className="grid grid-cols-2 gap-2 lg:flex">
        <input aria-label="Search fields" placeholder="Search fields" type="search" className={`${control} col-span-2 lg:flex-1`}
          value={query} onChange={event => setQuery(event.target.value)} />
        {visible.map(({ key, label, all }) => {
          const values = new Set(fields.map(field => field[key] || ""));
          if (values.delete("")) values.add("Not recorded");
          return (
            <select key={key} aria-label={label} className={`${control} lg:max-w-64`} value={selected[key]}
              onChange={event => setSelected({ ...selected, [key]: event.target.value })}>
              <option value="">{all}</option>
              {[...values].map(value => <option key={value}>{value}</option>)}
            </select>
          );
        })}
      </div>
      <div role="group" aria-label="Filter fields" className="flex gap-2 lg:flex-wrap">
        <button type="button" className={button} aria-pressed={!filter && !sensitiveOnly}
          onClick={() => { setFilter(""); setSensitiveOnly(false); }}>All {fields.length}</button>
        <button type="button" className={button} aria-pressed={sensitiveOnly}
          onClick={() => setSensitiveOnly(!sensitiveOnly)}>Sensitive {sensitive}</button>
        {labels.length > 0 && (
          <select aria-label="Planned handling" className={`${control} flex-1 lg:hidden`}
            value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="">All handling</option>
            {labels.map(([text, count]) => <option key={text} value={text}>{text} {count}</option>)}
          </select>
        )}
        {labels.map(([text, count]) => (
          <button key={text} type="button" className={`${button} hidden lg:block`} aria-pressed={filter === text}
            onClick={() => setFilter(filter === text ? "" : text)}>{text} {count}</button>
        ))}
      </div>
      <p aria-live="polite">Showing {shown.length} of {fields.length}</p>
      {shown.length > 0 && <FieldRows fields={shown} visible={visible} />}
    </details>
  );
}

type Phase = { name: string; number: number; start: number; steps: Evidence["steps"] };

/** Steps before the first named phase stay in an unnumbered group. */
function phasesOf(steps: Evidence["steps"]) {
  const phases: Phase[] = [];
  let number = 0;
  steps.forEach((step, start) => {
    if (step.phase || !start) phases.push({ name: step.phase ?? "", number: step.phase ? ++number : 0, start, steps: [] });
    phases.at(-1)?.steps.push(step);
  });
  return phases;
}

/** Who acts when: one row per role, one column per step. The cards below hold the text. */
function ProcessDiagram({ steps, phases }: { steps: Evidence["steps"]; phases: Phase[] }) {
  const lanes = [...new Set(steps.map(({ lane }) => lane))];
  const rows = steps.map(({ lane }) => lanes.indexOf(lane));
  const named = phases.filter(({ number }) => number);
  const top = named.length ? 2 : 1;
  const end = lanes.length + top;
  return (
    <div role="region" aria-label="Process diagram" tabIndex={0}
      className="mb-4 hidden isolate scroll-pl-52 scroll-pr-6 overflow-x-auto rounded-lg border border-current/20 lg:block">
      <div className="grid min-w-fit auto-rows-fr"
        style={{ gridTemplateColumns: `13rem repeat(${steps.length}, minmax(2.125rem, 1fr)) 1.5rem` }}>
        {named.length > 0 && (
          <strong className="sticky left-0 z-10 flex min-h-12 items-center border-r border-current/20 bg-white px-3 font-semibold"
            style={{ gridRow: 1, gridColumn: 1 }}>Phase</strong>
        )}
        {named.map(({ name, number, start, steps }) => (
          <Fragment key={number}>
            <div aria-hidden="true" className="border-l border-current/40" style={{ gridRow: `1 / ${end}`, gridColumn: start + 2 }} />
            {/* Narrow phases show only the number. The heading below holds the full name. */}
            <a href={`#phase-${number}`} aria-label={`Phase ${number}, ${name}`} title={name}
              className="@container z-[1] flex min-w-0 items-center px-0.5 leading-tight font-semibold hover:underline focus-visible:underline"
              style={{ gridRow: 1, gridColumn: `${start + 2} / span ${steps.length}` }}>
              <span className="line-clamp-2 @min-[5.5rem]:pl-1">P{number}<span className="hidden @min-[5.5rem]:inline"> · {name}</span></span>
            </a>
          </Fragment>
        ))}
        {lanes.map((lane, row) => (
          <Fragment key={lane}>
            <div aria-hidden="true" className="border-current/15 not-first:border-t bg-current/5" style={{ gridRow: row + top, gridColumn: "1 / -1" }} />
            <strong className="sticky left-0 z-10 flex min-h-12 items-center border-r border-current/20 bg-white px-3 py-1 leading-tight font-semibold"
              style={{ gridRow: row + top, gridColumn: 1 }}><span className="line-clamp-2">{lane || "Not recorded"}</span></strong>
          </Fragment>
        ))}
        {/* The absolute box keeps the SVG's own ratio from setting the row height. */}
        <div aria-hidden="true" className="relative" style={{ gridRow: `${top} / ${end}`, gridColumn: "2 / -2" }}>
          <svg className="absolute inset-0 size-full text-blue-400" viewBox={`0 0 ${steps.length} ${lanes.length}`} preserveAspectRatio="none">
            <polyline fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke"
              points={rows.map((row, step) => `${step + 0.5},${row + 0.5}`).join(" ")} />
          </svg>
        </div>
        {rows.map((row, step) => (
          <a key={step} href={`#step-${step + 1}`} aria-label={`Step ${step + 1}, ${lanes[row] || "Not recorded"}`}
            className="z-[1] grid size-8 place-items-center place-self-center rounded-full bg-blue-950 font-semibold text-blue-200 ring-1 ring-blue-400 hover:ring-3 focus-visible:ring-3"
            style={{ gridRow: row + top, gridColumn: step + 2 }}>{step + 1}</a>
        ))}
        {/* Fades steps that run past the edge. At the end it covers only the empty last column. */}
        <div aria-hidden="true" className="pointer-events-none sticky right-0 z-[2] w-6 justify-self-end bg-white [mask-image:linear-gradient(to_right,transparent,black)]"
          style={{ gridRow: `1 / ${end}`, gridColumn: "2 / -1" }} />
      </div>
    </div>
  );
}

function ProcessWalk({ steps }: { steps: Evidence["steps"] }) {
  if (!steps.length) return <p>Not recorded</p>;
  const phases = phasesOf(steps);
  const map = steps.length > 1;
  return (
    <>
      {map && <p className="text-sm">Numbers show recorded order only.</p>}
      {map && <ProcessDiagram steps={steps} phases={phases} />}
      {phases.map(({ name, number, start, steps }) => (
        <div key={start} id={number ? `phase-${number}` : undefined} className="scroll-mt-20 not-last-of-type:mb-6">
          {number > 0 && <h3 className="mb-3 text-lg font-semibold">Phase {number} · {name}</h3>}
          <ol aria-label={number ? `Phase ${number} steps` : "Recorded steps"} role="list"
            className={!map ? undefined : number
              ? "lg:grid lg:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] lg:gap-3"
              : "lg:grid lg:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))] lg:gap-3"}>
            {steps.map(({ lane, path, step }, position) => {
              const index = start + position;
              return (
                <li key={index} id={`step-${index + 1}`}
                  className={`relative flex scroll-mt-20 items-start gap-3 pb-4 last:pb-0 ${map ? "lg:rounded-lg lg:border lg:border-current/20 lg:bg-current/5 lg:p-3 lg:last:pb-3 lg:target:ring-2 lg:target:ring-blue-400" : ""}`}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-full bg-blue-950 font-semibold text-blue-200 ring-1 ring-blue-400">
                    {index + 1}
                  </span>
                  {position < steps.length - 1 && (
                    <span aria-hidden="true" className="absolute bottom-1 left-4 top-9 w-px bg-blue-400 lg:hidden">
                      <span className="absolute bottom-0 left-1/2 size-2 -translate-x-1/2 rotate-45 border-b border-r border-blue-400" />
                    </span>
                  )}
                  <div className={`grid min-w-0 flex-1 items-center gap-2 rounded-lg bg-current/5 px-3 py-2 whitespace-pre-wrap sm:grid-cols-[1fr_1fr_2fr] sm:gap-4 ${map ? "lg:grid-cols-1 lg:gap-1 lg:bg-transparent lg:p-0" : ""}`}>
                    <strong className="font-semibold"><span className="sr-only">Role: </span>{lane || "Not recorded"}</strong>
                    <span className={`max-w-full justify-self-start rounded-md bg-teal-950 px-2 py-1 text-sm text-teal-200 ${path === "Main" ? "max-sm:hidden" : ""} ${map ? path === "Main" ? "lg:hidden" : "lg:order-last" : ""}`}>
                      Path: {path || "Not recorded"}
                    </span>
                    <p><span className="sr-only">Step: </span>{step || "Not recorded"}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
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
        <DataMap fields={evidence.fields} />
      </Gate>
    </div>
  );
}
