import { ProjectEmpty } from "./ProjectEmpty.tsx";
import { useState } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";
import { StatusPill } from "./StatusPill.tsx";

export const registers = ["readiness", "scope", "requirements", "acceptance", "questions", "risks", "popia"] as const;
export type Register = typeof registers[number];
type List = Exclude<Register, "readiness">;
export const labels = { readiness: "Readiness", scope: "Scope", requirements: "Requirements", acceptance: "Acceptance", questions: "Questions", risks: "Risks", popia: "POPIA" };
const purpose = {
  scope: "The PM records what this release includes and excludes.",
  requirements: "The PM lists what the release must do and sets priorities.",
  acceptance: "The PM defines how to test each requirement.",
  questions: "The PM tracks unanswered questions and who will resolve them.",
  risks: "The PM records risks and flags those that block the release.",
  popia: "The PM marks which privacy requirements apply. The IO reviews each POPIA item.",
};
const decisions = { cleared: "Cleared", not_applicable: "Not applicable", adverse: "Adverse", open: "Open" };
type Row = {
  key: string;
  title: string;
  status: string;
  tone: "ok" | "wait" | "hot" | "todo";
  owner?: string;
  meta?: string;
};

function rows(view: ScopingView, register: List): Row[] {
  switch (register) {
    case "scope":
      return view.scope.map(x => ({
        ...x, status: x.scopeState === "in" ? "In" : x.scopeState === "out" ? "Out" : "Undecided",
        tone: x.scopeState ? "ok" : "wait",
      }));
    case "requirements":
      return view.requirements.map(x => {
        const tests = view.criteria.filter(c => c.covers.includes(x.key)).map(c => c.key);
        return {
          ...x, status: x.priority.charAt(0).toUpperCase() + x.priority.slice(1), tone: "todo",
          meta: [x.scopeKey ?? "No scope", x.step === undefined ? "No step" : "Step " + x.step,
            tests.length ? "Tests " + tests.join(", ") : "No test"].join(" · "),
        };
      });
    case "acceptance":
      return view.criteria.map(x => ({
        ...x, status: x.covers.length ? "Linked" : "Unlinked", tone: x.covers.length ? "ok" : "wait",
        meta: x.covers.length ? "Covers " + x.covers.join(", ") : "",
      }));
    case "popia":
      return view.popia.map(x => ({
        key: x.key, title: x.discovery ? "Discovery" : "", status: decisions[x.decision],
        tone: x.decision === "adverse" ? "hot" : x.decision === "open" ? "wait" : "ok",
      }));
    default:
      return view[register].map(x => ({
        ...x, status: !x.open ? "Closed" : x.blocking ? "Blocking" : "Open",
        tone: !x.open ? "ok" : x.blocking ? "hot" : "wait",
        meta: [x.open && x.blocking && "Open", "testKey" in x && x.testKey, x.due && "Due " + x.due].filter(Boolean).join(" · "),
      }));
  }
}

const control = "min-w-0 max-w-full rounded-lg border bg-transparent p-2";
export function ScopingRegisters({ view, register }: { view: ScopingView; register: List }) {
  const [query, search] = useState("");
  const [status, selectStatus] = useState("");
  const [owner, selectOwner] = useState("");
  const all = rows(view, register);
  const hasOwner = register === "requirements" || register === "questions" || register === "risks";
  const owners = [...new Set(all.map(x => x.owner).filter((x): x is string => !!x))].sort();
  const statuses = register === "questions" || register === "risks" ? ["Open", "Blocking", "Closed"] :
    [...new Set(all.map(x => x.status))];
  const ownerText = (x: Row) => hasOwner ? x.owner ?? "Unassigned" : "";
  const visible = all.filter(x =>
    (!status || status === x.status || (status === "Open" && x.status === "Blocking")) &&
    (!owner || (owner === "-" ? !x.owner : x.owner === owner.slice(1))) &&
    [x.key, x.title, x.status, x.meta, ownerText(x)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  function clear() {
    search("");
    selectOwner("");
    selectStatus("");
  }
  return <section aria-label={labels[register]} className="min-w-0 space-y-3 text-base [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="text-lg font-semibold">{register === "acceptance" ? "Acceptance criteria" : labels[register]}</h2>
      {register === "requirements" && (view.coverage === "draft" ? <StatusPill tone="wait">Draft</StatusPill> : <StatusPill tone="ok">Complete</StatusPill>)}
    </div>
    {!all.length ? <ProjectEmpty title="No entries yet"><p>{purpose[register]}</p></ProjectEmpty> : <>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 flex-auto">Search<input type="search" className={control} value={query} onChange={e => search(e.target.value)} /></label>
        <label className="grid min-w-0">{register === "requirements" ? "Priority" : "Status"}
          <select className={control} value={status} onChange={e => selectStatus(e.target.value)}>
            <option value="">All</option>
            {statuses.map(s => <option key={s}>{s}</option>)}
          </select>
        </label>
        {hasOwner && <label className="grid min-w-0">Owner
          <select className={control} value={owner} onChange={e => selectOwner(e.target.value)}>
            <option value="">All</option>
            {all.some(x => !x.owner) && <option value="-">Unassigned</option>}
            {owners.map(o => <option key={o} value={"+" + o}>{o}</option>)}
          </select>
        </label>}
        <button className={control} onClick={clear}>Clear filters</button>
      </div>
      <p role="status" className="text-sm">
        {register === "scope" && `${view.scopeCounts.in} In · ${view.scopeCounts.out} Out · `}
        Showing {visible.length} of {all.length}
      </p>
      {!visible.length ? <p>No matching records.</p> : <ul className="space-y-3">
        {visible.map(x => <li key={x.key} className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="font-mono">{x.key}</span>
            <span className="min-w-0 flex-auto font-medium">{x.title}</span>
            <StatusPill tone={x.tone}>{x.status}</StatusPill>
          </div>
          {(x.meta || hasOwner) && <p className="text-sm text-neutral-600 dark:text-neutral-400">{[x.meta, ownerText(x)].filter(Boolean).join(" · ")}</p>}
        </li>)}
      </ul>}
    </>}
  </section>;
}
