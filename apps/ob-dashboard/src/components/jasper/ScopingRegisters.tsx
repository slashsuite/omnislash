import { splitOwners } from "../../lib/owners.ts";
import { Button } from "@slashsuite/ui-react";
import { ProductPrivacy, type SavePrivacy } from "./ProductPrivacy.tsx";
import { ProjectEmpty } from "./ProjectEmpty.tsx";
import { recordKinds, ScopingEditor, type Draft, type Editor } from "./ScopingEditor.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";
import { StatusPill } from "./StatusPill.tsx";

export const registers = ["readiness", "scope", "requirements", "acceptance", "questions", "actions", "risks", "popia", "decisions", "signoffs"] as const;
export type Register = typeof registers[number];
type List = Exclude<Register, "readiness">;
export const labels = { readiness: "Readiness", scope: "Scope", requirements: "Requirements", acceptance: "Acceptance", questions: "Questions", actions: "Actions", risks: "Risks", popia: "POPIA", decisions: "Decisions", signoffs: "Sign-off conditions" };
const purpose = {
  scope: "The PM records what this release includes and excludes.",
  requirements: "The PM lists what the release must do and sets priorities.",
  acceptance: "The PM defines how to test each requirement.",
  questions: "The PM tracks unanswered questions and who will resolve them.",
  actions: "The PM tracks follow-up work and who will do it.",
  risks: "The PM records risks and flags those that block the release.",
  decisions: "The PM records decisions about this release.",
  signoffs: "The PM records the conditions for signing off this release.",
  popia: "The PM marks which privacy requirements apply. The IO reviews each POPIA item.",
};
const decisions = { cleared: "Cleared", not_applicable: "Not applicable", adverse: "Adverse", open: "Open" };
type Row = {
  key: string;
  title: string;
  answer?: string;
  open?: boolean;
  status?: string;
  extra?: { text: string; tone: "ok" | "wait" | "todo" };
  tone?: "ok" | "wait" | "hot" | "todo";
  owner?: string;
  due?: string;
  overdue?: true;
  meta?: string;
};

const requirementStatus = {
  proposed: { text: "Proposed", tone: "todo" },
  to_confirm: { text: "To confirm", tone: "wait" },
  confirmed: { text: "Confirmed", tone: "ok" },
} as const;

function rows(view: ScopingView, register: List): Row[] {
  switch (register) {
    case "scope":
      return view.scope.map(x => ({
        ...x, status: x.scopeState === "in" ? "In" : x.scopeState === "out" ? "Out" : x.proposed ? "Proposed" : "To decide",
        tone: x.scopeState ? "ok" : "wait",
      }));
    case "requirements":
      return view.requirements.map(x => {
        const tests = view.criteria.filter(c => c.covers.includes(x.key)).map(c => c.key);
        return {
          ...x, status: x.priority.charAt(0).toUpperCase() + x.priority.slice(1), tone: "todo",
          ...(x.state && { extra: requirementStatus[x.state] }),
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
    case "decisions":
    case "signoffs":
      return view[register].map(x => ({
        ...x,
        ...(x.outcome && { answer: x.outcome }),
        ...(x.due && { meta: "Due " + x.due }),
        ...(register === "signoffs" && { status: x.open ? "Open" : "Closed", tone: x.open ? "wait" : "ok" }),
      }));
    default:
      return view[register].map(x => ({
        ...x, status: !x.open ? "Closed" : x.blocking ? "Blocking" : "Open",
        tone: !x.open ? "ok" : x.blocking ? "hot" : "wait",
        meta: [x.open && x.blocking && "Open", "testKey" in x && x.testKey, x.due && "Due " + x.due].filter(Boolean).join(" · "),
      }));
  }
}

const control = "min-w-0 max-w-full rounded-lg border border-current/20 bg-transparent p-2";
type Props = { savePrivacy?: SavePrivacy | undefined; owner?: string | undefined; view: ScopingView; register: Register; editor: Editor | undefined };

export function ScopingRegisters({ savePrivacy, owner, view, register, editor }: Props) {
  const [draft, edit] = useState<Draft>();
  const addButton = useRef<HTMLButtonElement>(null);
  return <>
    {editor && <ScopingEditor {...editor} register={register} draft={draft} edit={edit} addButton={addButton} />}
    {register !== "readiness" && <RegisterList savePrivacy={savePrivacy} edit={edit} addButton={addButton} key={register + ":" + (owner ?? "")} owner={owner} view={view} register={register} editor={draft ? undefined : editor} />}
  </>;
}

function RegisterList({ savePrivacy, owner: initialOwner, view, register, editor, edit, addButton }: Props & {
  register: List;
  edit: (draft: Draft) => void;
  addButton: React.RefObject<HTMLButtonElement | null>;
}) {
  const addKind = recordKinds[register];
  const heading = useRef<HTMLHeadingElement>(null);
  const [selected, select] = useState<{ row: Row; trigger: HTMLButtonElement }>();
  const [query, search] = useState("");
  const all = rows(view, register).map(row => ({ ...row, names: splitOwners(row.owner) }));
  const hasOwner = ["requirements", "questions", "actions", "risks", "decisions", "signoffs"].includes(register);
  const owners = [...new Set(all.flatMap(x => x.names))].sort();
  const unassigned = all.some(x => !x.names.length);
  const [status, selectStatus] = useState(initialOwner ? "Open" : "");
  const [owner, selectOwner] = useState(() => {
    if (initialOwner === "-") return unassigned ? "-" : "";
    return initialOwner && owners.includes(initialOwner) ? "+" + initialOwner : "";
  });
  const statuses = register === "questions" || register === "risks" ? ["Open", "Blocking", "Closed"] :
    [...new Set(all.flatMap(x => x.status ? [x.status] : []))];
  const ownerText = (x: Row) => owners.length ? x.owner ?? "Unassigned" : "";
  const rowNote = (x: Row) => [ownerText(x), hasOwner && x.due && "Due " + x.due].filter(Boolean).join(" · ");
  const visible = all.filter(x =>
    (!status || status === x.status || (status === "Open" && x.status === "Blocking")) &&
    (!owners.length || !owner || (owner === "-" ? !x.names.length : x.names.includes(owner.slice(1)))) &&
    [x.key, x.title, x.status, x.extra?.text, register === "decisions" ? x.answer : undefined, x.meta, ownerText(x)].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  function clear() {
    search("");
    selectOwner("");
    selectStatus("");
  }
  const privacy = register === "requirements" && view.productPrivacy;
  const layout = privacy ? "grid gap-3 xl:grid-cols-[minmax(0,1fr)_23rem] xl:items-start xl:grid-rows-[auto_auto_auto_1fr]" : "space-y-3";
  return <section aria-label={labels[register]} className={"min-w-0 text-base [overflow-wrap:anywhere] " + layout}>
    <div className="flex flex-wrap items-center gap-3">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">{register === "acceptance" ? "Acceptance criteria" : labels[register]}</h2>
      {register === "requirements" && view.requirements.some(row => row.priority !== "could") &&
        (view.coverage === "draft" ? <StatusPill tone="wait">Draft coverage</StatusPill> :
          <StatusPill tone="ok">Coverage complete</StatusPill>)}
      {all.length > 0 && <p role="status" className="text-sm">
        {register === "scope" && `${view.scopeCounts.in} In · ${view.scopeCounts.out} Out · `}
        Showing {visible.length} of {all.length}{hasOwner && !owners.length && " · No owners recorded"}
      </p>}
      {editor && addKind && <button ref={addButton} className={control + " ml-auto h-11 px-3"}
        onClick={() => edit({ origin: register, kind: addKind, row: undefined })}>+ Add</button>}
    </div>
    {privacy && <div className="min-w-0 xl:col-start-2 xl:row-span-4 xl:row-start-1">
      <ProductPrivacy privacy={privacy} save={savePrivacy} />
    </div>}
    {register === "signoffs" && <p>A condition listed here is not a signature.</p>}
    {!all.length ? <ProjectEmpty title="No entries yet"><p>{purpose[register]}</p></ProjectEmpty> : <>
      <div className="flex flex-wrap gap-2">
        <input type="search" aria-label="Search" placeholder="Search" className={control + " h-11 flex-auto max-sm:basis-full"} value={query} onChange={e => search(e.target.value)} />
        {statuses.length > 0 && <select aria-label={register === "requirements" ? "Priority" : "Status"}
          className={control + " h-11 max-sm:flex-1"} value={status} onChange={e => selectStatus(e.target.value)}>
          <option value="">{register === "requirements" ? "Any priority" : "Any status"}</option>
          {statuses.map(s => <option key={s}>{s}</option>)}
        </select>}
        {owners.length > 0 && <select aria-label="Owner" className={control + " h-11 max-sm:flex-1"} value={owner} onChange={e => selectOwner(e.target.value)}>
          <option value="">Any owner</option>
          {unassigned && <option value="-">Unassigned</option>}
          {owners.map(o => <option key={o} value={"+" + o}>{o}</option>)}
        </select>}
        <button className={control + " h-11"} onClick={clear}>Clear filters</button>
      </div>
      {!visible.length ? <p>No matching records.</p> : <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
        {visible.map(x => <li key={x.key}>
          <button aria-haspopup="dialog" onClick={e => select({ row: x, trigger: e.currentTarget })}
            className="flex w-full items-baseline gap-3 px-3 py-2 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800">
            <span className="max-w-1/4 font-mono">{x.key}</span>
            <span className="min-w-0 flex-1 lg:flex lg:items-baseline lg:gap-3">
              <span className="min-w-0 flex-1 font-medium">{x.title}
                {register === "decisions" && x.answer && <span className="line-clamp-2 text-base font-normal wrap-anywhere">Outcome · {x.answer}</span>}
              </span>
              {rowNote(x) && <span className="block text-sm text-neutral-600 lg:max-w-1/3 dark:text-neutral-400">{rowNote(x)}</span>}
            </span>
            {x.overdue && <StatusPill tone="hot">Overdue</StatusPill>}
            {x.status && x.tone && <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row">
              <StatusPill tone={x.tone}>{x.status}</StatusPill>
              {x.extra && <StatusPill tone={x.extra.tone}>{x.extra.text}</StatusPill>}
            </span>}
          </button>
        </li>)}
      </ul>}
    </>}
    {selected && <ItemDialog {...selected} register={register} editor={editor} heading={heading} close={() => select(undefined)} />}
  </section>;
}

function ItemDialog({ row, trigger, register, editor, heading, close }: {
  heading: React.RefObject<HTMLHeadingElement | null>;
  row: Row; trigger: HTMLButtonElement; register: List; editor: Editor | undefined; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, edit] = useState<Draft>();
  const [pending, setPending] = useState(false);
  const dirty = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (pending) closeButton.current?.focus(); }, [pending]);
  const record = editor?.records.find(x => x.kind === recordKinds[register] && x.key === row.key);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const fallback = heading.current;
    node.showModal();
    return () => {
      node.close();
      (trigger.isConnected ? trigger : fallback)?.focus();
    };
  }, [trigger, heading]);
  function cancel() {
    if (!pending && (!dirty.current || window.confirm("Discard unsaved changes?"))) close();
  }
  function back() {
    if (pending || (dirty.current && !window.confirm("Discard unsaved changes?"))) return;
    dirty.current = false;
    edit(undefined);
    closeButton.current?.focus();
  }
  return <dialog ref={dialog} aria-labelledby="scoping-item" onCancel={e => { e.preventDefault(); cancel(); }}
    onClose={e => { if (!e.currentTarget.open) close(); }}
    onKeyDown={e => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
        return;
      }
      if (e.key !== "Tab") return;
      const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled");
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (e.target === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }}
    onChange={() => { dirty.current = true; }}
    className="m-auto max-h-[90dvh] w-full max-w-xl space-y-4 overflow-y-auto rounded-xl border border-neutral-700 bg-neutral-950 p-4 text-base text-neutral-100 shadow-xl backdrop:bg-black/65 sm:p-6">
    <div className="flex items-start justify-between gap-3">
      <h2 id="scoping-item" className="min-w-0 text-lg font-semibold">{row.key} · {row.title || labels[register]}</h2>
      <button ref={closeButton} className={control + " shrink-0"} aria-disabled={pending} onClick={cancel}>Close</button>
    </div>
    {draft && editor ? <ScopingEditor {...editor} register={register} draft={draft} edit={close} cancel={back} onPending={setPending} /> : <>
      {row.status && row.tone && <div className="flex flex-wrap gap-2">
        <StatusPill tone={row.tone}>{row.status}</StatusPill>
        {row.extra && <StatusPill tone={row.extra.tone}>{row.extra.text}</StatusPill>}
        {row.overdue && <StatusPill tone="hot">Overdue</StatusPill>}
      </div>}
      {row.owner && <p>Owner · {row.owner}</p>}
      {row.meta && <p>{row.meta}</p>}
      {(row.answer || ((register === "questions" || register === "risks") && !row.open)) && <div>
        <h3 className="font-semibold">{register === "questions" ? "Answer" : register === "risks" ? "Resolution" : "Outcome"}</h3>
        <p className="whitespace-pre-wrap">{row.answer || (register === "risks" ? "No resolution recorded." : "No answer recorded.")}</p>
      </div>}
      {record && <div className="flex flex-wrap items-center gap-3">
        <button className={control + " min-h-11"} onClick={() => edit({ origin: register, kind: record.kind, row: record })}>Edit</button>
        {register === "actions" && <Button onClick={() => edit({ origin: register, kind: record.kind, row: record, open: !row.open })}>
          {row.open ? "Mark as closed" : "Reopen"}
        </Button>}
        {(register === "questions" || register === "risks") && !row.open &&
          <button className={control + " min-h-11"} onClick={() => edit({ origin: register, kind: record.kind, row: record, open: true })}>
            {register === "risks" ? "Reopen risk" : "Reopen question"}
          </button>}
        {(register === "questions" || register === "risks") && row.open && <button className={control + " min-h-11"} onClick={() => edit({ origin: register, kind: record.kind, row: record, answer: true })}>{register === "risks" ? "Resolve risk" : "Answer and close"}</button>}
      </div>}
    </>}
  </dialog>;
}
