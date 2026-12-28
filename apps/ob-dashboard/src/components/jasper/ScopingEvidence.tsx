import { useState } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";
import type { AssignInput, ConfirmInput } from "../../../../cli/src/scoping-evidence.ts";

type Evidence = NonNullable<ScopingView["evidence"]>;
type Change<T> = Omit<T, "initiative" | "release" | "workspace">;
type Save<T> = (change: Change<T>) => Promise<{ error: string | null }>;
export type EvidenceActions = {
  owners?: { id: number; name: string }[];
  assign?: Save<AssignInput>;
  confirm: Save<ConfirmInput>;
};
const button = "rounded-lg border border-current/25 px-4 py-2 font-medium disabled:opacity-60";
function EvidenceItem({ row, choices, actions }: {
  row: Evidence["rows"][number]; choices: Evidence["choices"]; actions: EvidenceActions | undefined;
}) {
  const [draft, edit] = useState<Change<AssignInput> | null>(null);
  const [error, report] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { key, expected, seq, inputs, ownerPersonId } = row;
  const missing = draft?.inputs.filter(link =>
    !choices.some(choice => choice.key === link.key && choice.store === link.store)) ?? [];
  async function submit(save: () => Promise<{ error: string | null }>) {
    setBusy(true);
    try {
      const result = await save();
      report(result.error);
      if (!result.error) edit(null);
    } catch {
      report("Could not confirm the save. Reload Scoping before trying again.");
    } finally { setBusy(false); }
  }
  return <article aria-label={key} className="space-y-3 rounded-xl border border-current/20 p-4 text-base wrap-anywhere">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-semibold">{key}{row.owner && " · " + row.owner}</h3>
      <p>{row.confirmedAt ? "Confirmed " + row.confirmedAt.slice(0,10) : row.owner ? "Needs confirmation" : "No owner"}</p>
    </div>
    {!row.complete && <p>Complete pack links before confirming.</p>}
    {draft && actions?.assign ? <fieldset disabled={busy} className="min-w-0 space-y-3">
      <label className="block">Owner
        <select className="mt-1 block w-full rounded-lg border p-2" value={draft.ownerPersonId}
          onChange={event => edit({ ...draft, ownerPersonId: Number(event.target.value) })}>
          <option value={0}>Choose an owner</option>
          {actions.owners?.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select>
      </label>
      <p>Link at least one question, staff rule or process.</p>
      {missing.map(link => <div key={link.store + link.key} className="flex flex-wrap items-center gap-2">
        <span>{link.key} · Unavailable</span>
        <button className={button} onClick={() => edit({ ...draft, inputs: draft.inputs.filter(item => item !== link) })}>
          Remove {link.key}
        </button>
      </div>)}
      {choices.map(({ store, key, title, revision }) => {
        const selected = draft.inputs.some(link => link.key === key && link.store === store);
        return <label key={store + key} className="flex items-center gap-2 py-2">
          <input type="checkbox" checked={selected} onChange={() => edit({ ...draft, inputs: selected ?
            draft.inputs.filter(link => link.key !== key || link.store !== store) : [...draft.inputs, { store, key }] })} />
          {key} · {title} (revision {revision})
        </label>;
      })}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={!actions.owners?.some(person => person.id === draft.ownerPersonId) || !draft.inputs.length || missing.length > 0}
          onClick={() => submit(() => actions.assign!(draft))}>Save owner and links</button>
        <button className={button} onClick={() => { edit(null); report(null); }}>Cancel</button>
      </div>
    </fieldset> : <>
      <ul>{row.links.map(link => {
        const choice = choices.find(c => c.key === link.key && c.store === link.store);
        return <li key={link.store + link.key}>{link.key} · {choice ? choice.title + " (revision " + choice.revision + ")" : "Unavailable"}</li>;
      })}</ul>
      <div className="flex flex-wrap gap-2">
        {actions?.assign && <button disabled={busy} className={button} onClick={() => {
          report(null);
          edit({ key, expected, inputs: row.links,
            ownerPersonId: actions.owners?.some(person => person.id === ownerPersonId) ? ownerPersonId : 0 });
        }}>{row.owner ? "Change owner or links" : "Assign owner"}</button>}
        {actions && row.canConfirm && <button disabled={busy} className={button}
          onClick={() => submit(() => actions.confirm({ key, expected, seq, inputs }))}>Confirm</button>}
      </div>
    </>}
    {error && <p role="alert">{error}</p>}
  </article>;
}

export function ScopingEvidence({ evidence, actions }: { evidence: Evidence; actions?: EvidenceActions | undefined }) {
  return <section aria-label="Evidence owners" className="space-y-3">
    {evidence.rows.map(row => <EvidenceItem key={row.key} row={row} choices={evidence.choices} actions={actions} />)}
  </section>;
}
