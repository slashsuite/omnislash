import { ProjectEmpty } from "./ProjectEmpty.tsx";
import { Fragment, useEffect, useState, useSyncExternalStore } from "react";
import { BoardColumn } from "@slashsuite/ui-react";
import { getProjectActions, type Actions, type ProjectsHome } from "../../server/jasper/projects.ts";
import { StatusPill } from "./StatusPill.tsx";

const labels = ["Code", "Title", "Business", "Stage", "Days in stage", "Waiting on", "Next action"];
const size = 10;
const button = "cursor-pointer rounded-lg border border-current/25 px-3 py-2 aria-pressed:bg-current/10 aria-pressed:font-semibold disabled:opacity-50";
const link = "underline underline-offset-4";
type Props = { base: string; data: ProjectsHome };

function destination(base: string, id: string, stage: number) {
  const root = `/projects/releases/${id}`;
  switch (stage) {
    case 1: return [root + "/intake", "Open stage"];
    case 2: return [root + "/current-process", "Open current process"];
    case 3: return [root + "/scoping", "Open stage"];
    case 4: return [root + "/gate", "Open Scoped gate"];
    case 5: return [base + "/steering", "Open Steering"];
    default: return [root + "/intake", "Open release"];
  }
}

export function ReleaseTable({ base, data, start = 0, ready = true }: Props & { start?: number; ready?: boolean }) {
  const [response, setResponse] = useState<{ data: ProjectsHome; actions: Actions }>();
  const actions = response?.data === data ? response.actions : undefined;
  const rows = data.list.slice(start, start + size);
  useEffect(() => {
    const ids = data.list.slice(start, start + size).filter(r => r.stage <= 3).map(r => r.id);
    if (!ready || !ids.length) return;
    let current = true;
    const workspace = base === "/projects" ? "live" : "test";
    getProjectActions({ data: { workspace, ids } }).then(result => {
      if (current) setResponse({ data, actions: result });
    }).catch(() => {
      if (!current) return;
      console.warn("Jasper project actions unavailable");
      setResponse({ data, actions: {} });
    });
    return () => { current = false; };
  }, [base, data, start, ready]);

  return (
    <div className="overflow-x-auto rounded-lg border border-current/20">
      <table aria-label="Active releases" className="w-full text-left max-lg:block lg:table-fixed [&_th]:px-2 [&_th]:py-3 [&_td]:align-top lg:[&_td]:px-2 lg:max-xl:[&_td:nth-child(4)]:px-0 lg:[&_td]:py-3">
        <thead className="bg-current/5 text-sm max-lg:sr-only">
          <tr>{labels.map((label, i) => (
            <th key={label} scope="col" style={{ width: [15, 16, 13, 18, 8, 12, 18][i] + "%" }}>{label}</th>
          ))}</tr>
        </thead>
        <tbody className="max-lg:block">
          {rows.map(({ id, title, business, stage, days }) => {
            const [href, fallback] = destination(base, id, stage);
            const action = actions?.[id];
            const holder = action?.name
              ? <Fragment key="holder">{action.name} <span className="block text-sm">{action.role}</span></Fragment> : action?.role;
            const cells = [
              id, <a key="title" className={link + " font-semibold"} href={`/projects/releases/${id}`}>{title}</a>,
              business, <StatusPill key="stage" tone={stage <= 3 ? "todo" : stage <= 5 ? "wait" : "ok"}>{data.stages[stage - 1]!.name}</StatusPill>,
              days ?? "—", !actions && stage <= 3 ? "Loading…" : holder ?? "—", <a key="action" className={link} href={href}>{action?.text ?? fallback}</a>,
            ];
            return (
              <tr key={id} className="border-current/15 [overflow-wrap:anywhere] max-lg:block max-lg:space-y-2 max-lg:p-4 [&+tr]:border-t">
                {cells.map((cell, i) => (
                  <td key={labels[i]} className="max-lg:grid max-lg:grid-cols-[7rem_1fr] max-lg:gap-3">
                    <span aria-hidden className="text-sm font-medium lg:hidden">{labels[i]}</span>
                    <div className="min-w-0">{cell}</div>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  return () => window.removeEventListener("storage", refresh);
}

export function ProjectsList({ base, data }: Props) {
  const { counts, stages, list } = data;
  const key = "jasper:view:" + base;
  const [selection, setBoard] = useState<boolean | null>(null);
  const [start, setStart] = useState(0);
  const saved = useSyncExternalStore(subscribe, () => {
    try { return localStorage.getItem(key) === "board"; }
    catch { return false; }
  }, () => null);
  const board = selection ?? saved;
  function choose(value: boolean) {
    setBoard(value);
    try { localStorage.setItem(key, value ? "board" : "table"); }
    catch { /* Storage is optional. */ }
  }
  return (
    <div className={`w-full space-y-4 text-base ${board && list.length ? "" : "max-w-[1132px]"}`}>
      <div className="flex max-w-[1132px] flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">Projects</h1>
        {!!list.length && <div className="flex gap-2">
          <button className={button} aria-pressed={!board} onClick={() => choose(false)}>Table view</button>
          <button className={button} aria-pressed={!!board} onClick={() => choose(true)}>Board view</button>
        </div>}
      </div>
      <dl data-counts className="grid max-w-[1132px] grid-cols-2 gap-3 md:grid-cols-4">
        {Object.entries({ Initiatives: counts.initiatives, "Active releases": counts.active, Paused: counts.paused, Closed: counts.closed })
          .map(([label, value]) => <div key={label} className="rounded-lg border border-current/20 p-4">
            <dt>{label}</dt>
            <dd className="text-2xl font-semibold">{value}</dd>
          </div>)}
      </dl>
      {!list.length ? (
        <ProjectEmpty title={counts.paused || counts.closed ? "No active requests" : "No requests yet"}
          link={{ href: base + "/requests/new", label: "New request" }}>
          {base === "/projects/test" && <p>Test requests stay separate from Live projects.</p>}
          <p>Staff can start a request by describing the problem, who does the work today and what success looks like.</p>
        </ProjectEmpty>
      ) : board ? (
        <section aria-label="Releases by stage" tabIndex={0}
          className="grid grid-cols-1 gap-3 md:grid-flow-col md:auto-cols-[minmax(230px,1fr)] md:grid-cols-none md:overflow-x-auto">
          {stages.map(s => (
            <div key={s.stage} className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere] [&>section]:w-full [&>section]:rounded-lg [&>section]:p-4">
              <BoardColumn title={`${s.stage}. ${s.name}`} count={s.count} empty="No releases">
                {s.cards.map(card => (
                  <a key={card.id} href={`/projects/releases/${card.id}`} className="block space-y-1 hover:underline">
                    <span className="block text-sm">{card.business} · {card.id}</span>
                    <span className="block">{card.title}</span>
                  </a>
                ))}
              </BoardColumn>
              {s.showing && <p className="px-3 text-sm">{s.showing}</p>}
            </div>
          ))}
        </section>
      ) : (
        <>
          <ReleaseTable ready={board !== null} key={start} base={base} data={data} start={start} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span aria-live="polite" className="mr-auto text-sm">{start + 1}–{Math.min(start + size, list.length)} of {list.length}</span>
            <button className={button} disabled={!start} onClick={() => setStart(start - size)}>Previous</button>
            <button className={button} disabled={start + size >= list.length} onClick={() => setStart(start + size)}>Next</button>
          </div>
        </>
      )}
    </div>
  );
}
