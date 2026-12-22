import { labels, type Register } from "./ScopingRegisters.tsx";
import { useEffect, useRef, useState } from "react";
import type { editableRecords } from "../../server/jasper/scoping-facts.ts";
import type { SaveResult } from "../../server/jasper/scoping-write.ts";
import type { ScopingInput } from "../../../../cli/src/scoping-plan.ts";

export type Editor = {
  records: Awaited<ReturnType<typeof editableRecords>>;
  save: (change: Pick<ScopingInput, "kind" | "id" | "expect" | "fields" | "resolution">) => Promise<SaveResult>;
  reload: () => Promise<void>;
};
const control = "block w-full min-w-0 rounded border border-current/20 bg-transparent p-2";
const button = "rounded border border-current/20 px-3 py-2 disabled:opacity-50";
const kinds = ["requirement", "criterion", "question", "risk"];

export const recordKinds: Partial<Record<Register, string>> = {
  scope: "scope", requirements: "requirement", acceptance: "criterion", questions: "question", risks: "risk",
};

// Keep the revision that populated the form even if the router refreshes its loader.
export type Draft = { kind: string; answer?: true; origin: Register; row: Editor["records"][number] | undefined };

export function ScopingEditor({ records, save, reload, register, draft, edit, cancel, addButton, onPending }: Editor & {
  register: Register;
  draft: Draft | undefined;
  edit: (draft: Draft | undefined) => void;
  addButton?: React.RefObject<HTMLButtonElement | null>;
  cancel?: () => void;
  onPending?: (pending: boolean) => void;
}) {
  const [choice, choose] = useState(records[0]?.id ?? "new-requirement");
  const answer = useRef<HTMLTextAreaElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const scopeState = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (draft) {
      opened.current = true;
      (answer.current ?? first.current ?? scopeState.current)?.focus();
    } else if (opened.current) (trigger.current ?? addButton?.current)?.focus();
  }, [draft, addButton]);
  const [pending, wait] = useState(false);
  const [result, report] = useState<SaveResult>({});
  const row = draft ? draft.row : records.find(x => x.id === choice);
  const kind = draft?.kind ?? row?.kind ?? choice.slice(4);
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
        if (!draft?.answer) {
          data.forEach((v, k) => { fields[k] = String(v); });
          if (kind === "question" || kind === "risk") fields.blocking = data.has("blocking");
        }
        const reply = await save({ kind, fields, ...(draft?.answer && { resolution: String(data.get("resolution")) }), ...(row && { id: row.id, expect: row.revision }) });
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
  if (!draft && register !== "readiness") return null;
  return <section aria-label="Scoping editor" className="space-y-3 rounded border border-current/20 p-4">
    {draft && !active && <p>Resume your draft in {labels[draft.origin]} or cancel it there before starting another.</p>}
    {!draft ? <>
      <label className="block">Planning record
        <select className={control} value={choice} onChange={e => choose(e.target.value)}>
          {kinds.map(k => <option key={k} value={"new-" + k}>New {k}</option>)}
          {records.map(x => <option key={x.id} value={x.id}>{x.key} · {x.title}</option>)}
        </select>
      </label>
      <button ref={trigger} className={button} onClick={() => edit({ origin: register, kind, row })}>{row ? "Edit record" : "Add " + kind}</button>
    </> : <form hidden={!active} onSubmit={e => { e.preventDefault(); void submit(e.currentTarget); }}>
      <fieldset disabled={pending} className="grid min-w-0 grid-cols-1 gap-3">
        <legend className={cancel ? "sr-only" : "mb-3 font-semibold"}>{row ? row.key + " · " + row.title : "New " + kind}</legend>
        {draft.answer ? <label>Answer<textarea ref={answer} className={control} required rows={5} name="resolution" /></label> :
          kind === "scope" ? <label>Scope state
          <select ref={scopeState} className={control} name="scope_state" required defaultValue={value("scope_state")}>
            <option value="">Choose In or Out</option><option value="in">In</option><option value="out">Out</option>
          </select>
        </label> : <>
          <label>Title<input ref={first} className={control} required name="title" defaultValue={row?.title} /></label>
          {kind === "requirement" && <>
            <label>Priority<select className={control} required name="priority" defaultValue={value("priority") || "must"}>
              <option value="must">Must</option><option value="should">Should</option><option value="could">Could</option>
            </select></label>
            {link("scope", "Scope", "scope")}
            <label>Rollout step<input className={control} name="step" type="number" min="1" max="2147483647" defaultValue={value("step")} /></label>
          </>}
          {kind === "criterion" && link("covers", "Covers", "requirement")}
          {kind === "question" && link("test", "Test", "criterion")}
          {(kind === "question" || kind === "risk") &&
            <label><input type="checkbox" name="blocking" defaultChecked={!row || !!row.fields.blocking} /> Blocking</label>}
          <label>Owner<input className={control} name="owner" defaultValue={value("owner")} /></label>
          <label>Due<input className={control} name="due" type="date" defaultValue={value("due")} /></label>
        </>}
        {unavailable && <p role="alert">This record is no longer editable.</p>}
        {result.error && <p role="alert">{result.error}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={result.stale || unavailable} type="submit">{pending ? "Saving…" : draft.answer ? "Answer and close" : "Save"}</button>
          <button className={button} type="button" onClick={cancel ?? (() => { edit(undefined); report({}); })}>Cancel</button>
          {result.stale && <button className={button} type="button" onClick={() => void submit()}>Reload Scoping</button>}
        </div>
      </fieldset>
    </form>}
  </section>;
}
