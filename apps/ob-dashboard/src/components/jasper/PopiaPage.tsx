import { useState } from "react";
import type { PopiaAction, popiaView } from "../../../../cli/src/popia-review.ts";
import { StatusPill } from "./StatusPill.tsx";

type View = Awaited<ReturnType<typeof popiaView>>;
type Row = View["rows"][number];
type Props = { view: View; save: (action: PopiaAction) => Promise<string | undefined>; reload: () => Promise<void> };
const approved = (row: Row) => row.status === "Cleared" || row.status === "Exempt";
const decided = (row: Row) => approved(row) || row.status === "Rejected";
const panel = "min-w-0 space-y-3 rounded-lg border border-current/20 p-4";
const field = "block min-h-11 w-full rounded border border-current/40 bg-transparent p-2";
const button = "min-h-11 rounded border border-current/40 px-4 font-medium hover:bg-current/5 disabled:opacity-60";
const option = "flex min-h-11 items-center gap-3";

export function PopiaPage({ view, save, reload }: Props) {
  const { rows, readOnly, canRecord } = view;
  const marked = rows.filter(row => row.discovery);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ id: string; message: string }>();
  const [generation, reset] = useState(0);
  async function submit(action: PopiaAction) {
    setBusy(true);
    setError(undefined);
    const id = action.type === "mark" ? "mark" : action.id;
    try {
      const message = await save(action);
      if (message) setError({ id, message });
    } catch {
      setError({ id, message: "Could not confirm the save. Reload items before trying again." });
    } finally { setBusy(false); }
  }
  const alert = (id: string) => error?.id === id && <div role="alert">
    <p>{error.message}</p>
    <button className={button} onClick={async () => { await reload(); reset(generation + 1); setError(undefined); }}>Reload items</button>
  </div>;
  const pending = marked.some(row => !approved(row)) ? marked : rows;
  const next = !marked.length ? "The PM marks the items needed for discovery."
    : pending.some(row => row.status === "Rejected") ? "The PM or information officer can reopen rejected items."
    : pending.some(row => !decided(row) && row.status !== "Waiting for IO") ? "The PM records evidence or a reason for each outstanding item."
    : pending.some(row => !decided(row)) ? "The information officer or deputy reviews the recorded items."
    : "All POPIA items are cleared or exempt.";
  return <fieldset key={generation} disabled={busy} className="min-w-0 space-y-5 text-base wrap-anywhere">
    <div className="space-y-1">
      <h2 className="text-xl font-semibold">POPIA items</h2>
      <p>{marked.filter(decided).length} of {marked.length} discovery items decided</p>
      <p>{rows.filter(decided).length} of 14 decided for the freeze</p>
      <p>{readOnly || next}</p>
    </div>
    {canRecord && <section className={panel}>
      <h3 className="font-semibold">Needed for discovery</h3>
      <form onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({ type: "mark", ids: rows.filter(row => decided(row) ? row.discovery : data.has(row.id)).map(row => row.id),
          revisions: Object.fromEntries(rows.map(row => [row.id, row.revision])) });
      }}>
        <div className="grid gap-x-5 md:grid-cols-2">
          {rows.map(row => <label key={row.id + row.discovery} className={option}>
            <input type="checkbox" name={row.id} defaultChecked={row.discovery} disabled={decided(row)} />
            <span>{row.id} · {row.name}{decided(row) && <span className="block text-sm">Reopen this item to change it.</span>}</span>
          </label>)}
        </div>
        <button className={button}>Save discovery items</button>
      </form>
      {alert("mark")}
    </section>}
    {[...marked, ...rows.filter(row => !row.discovery)].map(row =>
      <article key={row.id} aria-labelledby={row.id} className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={row.id} className="font-semibold">{row.id} · {row.name}</h3>
          <div className="flex items-center gap-2 text-sm [&_*]:text-sm">
            {row.discovery && "Discovery"}
            <StatusPill tone={approved(row) ? "ok" : row.status === "Rejected" ? "hot" : "wait"}>{row.status}</StatusPill>
          </div>
        </div>
        <Item key={row.status + row.detail?.recordedAt} row={row} view={view} submit={submit} />
        {alert(row.id)}
      </article>)}
  </fieldset>;
}

function Item({ row, view, submit }: { row: Row; view: View; submit: (action: PopiaAction) => void }) {
  const { id, revision, detail } = row;
  const [applies, setApplies] = useState(detail?.applicable !== 0);
  if (!detail) return null;
  return <>
    {detail.changed && <p>The request changed after this decision.</p>}
    {detail.recordedBy && <p>{detail.applicable ? "Applies" : "Does not apply"} · Recorded by {detail.recordedBy}</p>}
    {detail.reason && <p className="whitespace-pre-wrap">{detail.reason}</p>}
    {detail.evidence.map(doc => <div key={doc.id}><strong>{doc.title}</strong><p className="whitespace-pre-wrap">{doc.body}</p></div>)}
    {detail.decidedBy && <p>Decided by {detail.decidedBy}</p>}
    {detail.exception && <div>Signed exception{detail.exceptionEvidence.map(doc => <p key={doc.id}>{doc.title} · {doc.body}</p>)}</div>}
    {detail.reopenedReason && <p>Reopened because {detail.reopenedReason}</p>}
    {view.canRecord && !decided(row) && <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const value = (name: string) => String(data.get(name) ?? "");
      submit({ type: "record", id, revision, applicable: applies, title: value("title"), note: value("note"),
        reason: value("reason"), keep: data.getAll("keep").map(String) });
    }}>
      <div className="flex flex-wrap gap-x-5">
        {[true, false].map(value => <label key={String(value)} className={option}>
          <input type="radio" name="applies" checked={applies === value} onChange={() => setApplies(value)} />
          {value ? "Applies" : "Does not apply"}
        </label>)}
      </div>
      {applies ? <>
        {detail.evidence.map(doc => <label key={doc.id} className={option}>
          <input type="checkbox" name="keep" value={doc.id} defaultChecked />Keep {doc.title}
        </label>)}
        <label className="block">Evidence title<input className={field} name="title" required={!detail.evidence.length} /></label>
        <label className="block">Evidence note<textarea className={field} name="note" required={!detail.evidence.length} /></label>
      </> : <label className="block">Reason<textarea className={field} name="reason" required defaultValue={detail.reason ?? ""} /></label>}
      <button className={button}>Save record</button>
    </form>}
    {view.canDecide && row.status === "Waiting for IO" && <div className="flex flex-wrap items-center gap-3">
      <button disabled={detail.own} className={button} onClick={() => submit({ type: "sign", id, revision,
        decision: detail.applicable ? "cleared" : "not_applicable" })}>{detail.applicable ? "Clear" : "Exempt"}</button>
      <button disabled={detail.own} className={button} onClick={() => submit({ type: "sign", id, revision, decision: "adverse" })}>Reject</button>
      {detail.own && <p>A deputy IO cannot decide their own record.</p>}
    </div>}
    {view.canReopen && decided(row) && <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      submit({ type: "reopen", id, revision, reason: String(new FormData(event.currentTarget).get("reason")) });
    }}>
      <label className="block">Reason to reopen<textarea className={field} required name="reason" /></label>
      <button className={button}>Reopen</button>
    </form>}
  </>;
}
