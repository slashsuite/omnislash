import { labels, type Register } from "./ScopingRegisters.tsx";
import { useEffect, useRef, useState } from "react";
import type { editableRecords } from "../../server/jasper/scoping-facts.ts";
import type { SaveResult } from "../../server/jasper/scoping-write.ts";
import type { ScopingInput } from "../../../../cli/src/scoping-plan.ts";

export type Editor = {
  records: Awaited<ReturnType<typeof editableRecords>>;
  save: (change: Pick<ScopingInput, "kind" | "id" | "expect" | "fields" | "resolution" | "open">) => Promise<SaveResult>;
  reload: () => Promise<void>;
};
const control = "min-h-11 block w-full min-w-0 rounded border border-current/20 bg-transparent p-2";
const button = "min-h-11 rounded border border-current/20 px-3 py-2 disabled:opacity-50";

export const recordKinds: Partial<Record<Register, string>> = {
  decisions: "decision", signoffs: "signoff", scope: "scope", requirements: "requirement", acceptance: "criterion", questions: "question", actions: "action", risks: "risk",
};

const names: Record<string, string> = { scope: "scope item", criterion: "acceptance criterion", signoff: "sign-off condition" };

// Keep the revision that populated the form even if the router refreshes its loader.
export type Draft = { kind: string; answer?: true; open?: boolean; origin: Register; row: Editor["records"][number] | undefined };

export function ScopingEditor({ records, save, reload, register, draft, edit, cancel, addButton, onPending }: Editor & {
  register: Register;
  draft: Draft | undefined;
  edit: (draft: Draft | undefined) => void;
  addButton?: React.RefObject<HTMLButtonElement | null>;
  cancel?: () => void;
  onPending?: (pending: boolean) => void;
}) {
  const answer = useRef<HTMLTextAreaElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (draft) {
      opened.current = true;
      (answer.current ?? first.current ?? confirm.current)?.focus();
    } else if (opened.current) addButton?.current?.focus();
  }, [draft, addButton]);
  const [pending, wait] = useState(false);
  const [result, report] = useState<SaveResult>({});
  if (!draft) return null;
  const { row, kind, open } = draft;
  const confirmation = kind === "question" ? "Reopen this question? Its current answer is removed from this page." :
    kind === "risk" ? "Reopen this risk? Its current resolution is removed from this page." :
    open ? "Reopen this action?" : "Mark this action as closed?";
  const value = (name: string) => String(row?.fields[name] ?? "");
  const link = (name: string, label: string, target: string) => (
    <label>{label}
      <select className={control} name={name} defaultValue={value(name)} required={name === "covers"}>
        <option value="">{name === "covers" ? "Choose a requirement" : "None"}</option>
        {value(name) && !records.some(x => x.kind === target && x.key === value(name)) &&
          <option value={value(name)}>{value(name)} · Unavailable in this release</option>}
        {records.filter(x => x.kind === target).map(x => <option key={x.id} value={x.key}>{x.key} · {x.title}</option>)}
      </select>
    </label>
  );
  async function submit(form?: HTMLFormElement) {
    if (pending || (form && (result.stale || unavailable))) return;
    wait(true);
    onPending?.(true);
    report({});
    try {
      if (form) {
        const data = new FormData(form);
        const fields: ScopingInput["fields"] = {};
        if (!draft?.answer && open === undefined) {
          data.forEach((v, k) => { fields[k] = String(v); });
          if (kind === "question" || kind === "risk") fields.blocking = data.has("blocking");
        }
        const reply = await save({ kind, fields, ...(open !== undefined && { open }), ...(draft?.answer && { resolution: String(data.get("resolution")) }), ...(row && { id: row.id, expect: row.revision }) });
        if (reply.error) { report(reply); return; }
      }
      await reload();
      edit(undefined);
    } catch {
      report({ error: "Could not confirm the latest changes. Reload before trying again.", stale: true });
    } finally { wait(false); onPending?.(false); }
  }
  const unavailable = !!draft && !!row && !records.some(x => x.id === row.id && x.kind === kind && x.key === row.key);
  const active = draft?.origin === register;
  return <section aria-label="Scoping editor" className="space-y-3 rounded border border-current/20 p-4">
    {!active && <p>Resume your draft in {labels[draft.origin]} or cancel it there before starting another.</p>}
    <form hidden={!active} onSubmit={e => { e.preventDefault(); void submit(e.currentTarget); }}>
      <fieldset disabled={pending} className="grid min-w-0 grid-cols-1 gap-3">
        <legend className={cancel ? "sr-only" : "mb-3 font-semibold"}>{row ? row.key + " · " + row.title : "New " + (names[kind] ?? kind)}</legend>
        {open !== undefined ? <p>{confirmation}</p> :
          draft.answer ? <label>{kind === "risk" ? "How was this risk resolved?" : "Answer"}<textarea ref={answer} className={control} required rows={5} name="resolution" /></label> :
        <>
          <label>Title<input ref={first} className={control} required name="title" defaultValue={row?.title} /></label>
          {kind === "scope" && <label>Status
            <select className={control} name="scope_state" defaultValue={value("scope_state")}>
              <option value="">To decide</option><option value="proposed">Proposed</option>
              <option value="in">In</option><option value="out">Out</option>
            </select>
          </label>}
          {kind === "requirement" && <>
            <label>Priority<select className={control} required name="priority" defaultValue={value("priority") || "must"}>
              <option value="must">Must</option><option value="should">Should</option><option value="could">Could</option>
            </select></label>
            <label>Status<select className={control} name="scope_state" defaultValue={value("scope_state")}>
              <option value="">Not set</option><option value="proposed">Proposed</option>
              <option value="to_confirm">To confirm</option><option value="confirmed">Confirmed</option>
            </select></label>
            {link("scope", "Scope", "scope")}
            <label>Rollout step<input className={control} name="step" type="number" min="1" max="2147483647" defaultValue={value("step")} /></label>
          </>}
          {kind === "criterion" && link("covers", "Covers", "requirement")}
          {kind === "question" && link("test", "Test", "criterion")}
          {(kind === "question" || kind === "risk") &&
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="blocking" defaultChecked={!row || !!row.fields.blocking} /> Blocking</label>}
          {kind !== "scope" && <>
            <label>Owner<input className={control} name="owner" defaultValue={value("owner")} /></label>
            <label>Due<input className={control} name="due" type="date" defaultValue={value("due")} /></label>
          </>}
        </>}
        {unavailable && <p role="alert">This record is no longer editable.</p>}
        {result.error && <p role="alert">{result.error}</p>}
        <div className="flex flex-wrap gap-2">
          <button ref={confirm} className={button} disabled={result.stale || unavailable} type="submit">
            {pending ? "Saving…" : open !== undefined ? (open ? "Reopen" : "Mark as closed") : draft.answer ? (kind === "risk" ? "Resolve risk" : "Answer and close") : "Save"}
          </button>
          <button className={button} type="button" onClick={cancel ?? (() => { edit(undefined); report({}); })}>Cancel</button>
          {result.stale && <button className={button} type="button" onClick={() => void submit()}>Reload Scoping</button>}
        </div>
      </fieldset>
    </form>
  </section>;
}
