import { useState } from "react";
import type { PackChange } from "../../../../cli/src/scoping-pack.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

type Pack = NonNullable<ScopingView["pack"]>;
type Ready = Extract<Pack, { available: true }>;
type Item = Ready["items"][number];
export type SavePack = (change: PackChange) => Promise<{ error: string | null }>;
const button = "min-h-11 rounded border border-current/30 px-4 py-2 font-medium disabled:opacity-60";
const field = "block min-h-11 w-full min-w-0 rounded border border-current/30 bg-transparent p-2 text-base";
const rule = (value: string) => value === "not_applicable" ? "Not applicable" : value;

function PackForm({ pack, item, itemKey, submit, cancel, busy }: {
  pack: Ready; item: Item | undefined; itemKey: string; submit: (change: PackChange) => void; cancel: () => void; busy: boolean;
}) {
  const initial = item?.complete ? item.links : null;
  const [requirement, choose] = useState(initial?.requirement.key ?? "");
  const tests = pack.tests.filter(t => t.covers === requirement);
  return <form className="min-w-0 space-y-3 rounded-lg border border-current/20 p-3" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const lines = (name: string) => value(name).split(/\r?\n/).map(line => line.trim());
    const ref = ({ key, revision }: { key: string; revision: number }) => ({ key, revision });
    submit({ key: itemKey, expected: item?.expected ?? null, action: "record", text: value("text"),
      reviewer: value("reviewer"), lawfulGround: value("lawfulGround"), staffRule: value("staffRule") as Item["staffRule"],
      fields: lines("fields"), recipients: lines("recipients"),
      requirement: ref(pack.requirements.find(r => r.key === requirement)!),
      criterion: ref(tests.find(t => t.key === value("criterion"))!) });
  }}>
    <h4 className="font-semibold">{itemKey}</h4>
    <p>You can change an item later, but you cannot remove it.</p>
    <label className="block">{itemKey.startsWith("C") ? "Claim" : "Purpose"}
      <textarea className={field} required name="text" maxLength={2000} defaultValue={item?.text} /></label>
    <label className="block">Lawful ground<input className={field} required name="lawfulGround" maxLength={300} defaultValue={item?.lawfulGround} /></label>
    <p className="text-sm">Enter one field or recipient per line, up to 20 of each and 300 characters per line.</p>
    <label className="block">Fields<textarea className={field} required name="fields" defaultValue={item?.fields.join("\n")} /></label>
    <label className="block">Recipients<textarea className={field} required name="recipients" defaultValue={item?.recipients.join("\n")} /></label>
    <label className="block">Reviewer<input className={field} required name="reviewer" maxLength={300} defaultValue={item?.reviewer} /></label>
    <p className="text-sm">Name the business reviewer. This does not grant access or count as an IO check.</p>
    <label className="block">Staff rule<select className={field} required name="staffRule" defaultValue={item?.staffRule ?? ""}>
      <option value="">Choose a staff rule</option>
      {["SR-1","SR-2","SR-4","not_applicable"].map(v => <option key={v} value={v}>{rule(v)}</option>)}
    </select></label>
    <label className="block">Requirement<select className={field} required value={requirement} onChange={e => choose(e.target.value)}>
      <option value="">Choose a requirement</option>
      {pack.requirements.filter(r => pack.tests.some(t => t.covers === r.key)).map(r =>
        <option key={r.key} value={r.key}>{r.key} · v{r.revision} · {r.title}</option>)}
    </select></label>
    <label className="block">Acceptance test<select className={field} required name="criterion" key={requirement}
      defaultValue={initial?.requirement.key === requirement ? initial.criterion.key : ""}>
      <option value="">Choose a test</option>
      {tests.map(t => <option key={t.key} value={t.key}>{t.key} · v{t.revision} · {t.title}</option>)}
    </select></label>
    <div className="flex flex-wrap gap-2">
      <button className={button} disabled={busy}>Save</button>
      <button className={button} disabled={busy} type="button" onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

export function ScopingPack({ pack, save }: { pack: Pack; save?: SavePack | undefined }) {
  const [draft, edit] = useState<{ pack: Ready; key: string; item?: Item }>();
  const [error, report] = useState<string | null>(null);
  const [busy, pending] = useState(false);
  if (!pack.available) return <p>The pack could not be read. Reload Scoping.</p>;
  const { items, canRecord, io } = pack;
  const hasTest = pack.requirements.some(r => pack.tests.some(t => t.covers === r.key));
  async function submit(change: PackChange) {
    if (!save || busy) return;
    pending(true);
    try {
      const result = await save(change);
      report(result.error);
      if (!result.error) edit(undefined);
    } catch {
      report("Could not confirm the save. Reload Scoping before trying again.");
    } finally {
      pending(false);
    }
  }
  return <div className="min-w-0 space-y-4 text-base wrap-anywhere">
    <p>{items.filter(i => i.checked).length} of {items.length} items checked</p>
    {pack.nextClaim === "C-1" && <p>The pack needs a claim.</p>}
    {pack.nextPurpose === "P-1" && <p>The pack needs a purpose.</p>}
    {!pack.editable && <p>This pack is read only. Changes require active, unfrozen Scoping.</p>}
    {!hasTest && <p>Add a requirement and its acceptance test first.</p>}
    {io && <p>To ask for a change, contact the PM.</p>}
    {(["claim","purpose"] as const).map(kind => {
      const next = kind === "claim" ? pack.nextClaim : pack.nextPurpose;
      return <div className="space-y-3" key={kind}>
        <h3 className="font-semibold">{kind === "claim" ? "Claims" : "Purposes"}</h3>
        {items.filter(i => i.key.startsWith(next[0]!)).map(item => <article key={item.key} aria-label={item.key}
          className="space-y-2 rounded-lg border border-current/20 p-3">
          <h4 className="font-semibold">{item.key} · Version {item.revision}</h4>
          <p>{!item.complete ? "Links changed" : item.checked ? (item.solo ? "Checked · Solo sign-off" : "Checked") : "Waiting for IO"}</p>
          <p className="whitespace-pre-wrap">{item.text}</p>
          <p>Lawful ground: {item.lawfulGround}</p>
          <p>Fields: {item.fields.join(", ")}</p>
          <p>Recipients: {item.recipients.join(", ")}</p>
          <p>Reviewer: {item.reviewer}</p>
          <p>Staff rule: {rule(item.staffRule)}</p>
          {item.links ? <p>Requirement {item.links.requirement.key} · v{item.links.requirement.revision} / Test {item.links.criterion.key} · v{item.links.criterion.revision}</p>
            : <p>This item links to a document and cannot be changed here.</p>}
          {!item.complete && <p>{item.links ? "The linked requirement or test changed." : "The linked document changed."}</p>}
          {canRecord && item.links && hasTest && !draft && <button className={button} disabled={busy}
            onClick={() => edit({ pack, key: item.key, item })}>Change</button>}
          {io && !item.checked && !draft && <>
            <button className={button} disabled={busy || !item.canCheck} onClick={() => void submit({
              action: "check", key: item.key, expected: item.expected,
            })}>Mark as checked</button>
            {item.complete && item.reason && <p className="text-sm">{item.reason}</p>}
          </>}
        </article>)}
        {canRecord && hasTest && !draft && <button className={button} disabled={busy}
          onClick={() => edit({ pack, key: next })}>Add {kind}</button>}
        {canRecord && draft?.key.startsWith(next[0]!) && <PackForm pack={draft.pack} item={draft.item} itemKey={draft.key}
          busy={busy} submit={submit} cancel={() => { edit(undefined); report(null); }} />}
      </div>;
    })}
    {busy && <p role="status">Saving…</p>}
    {error && <div role="alert"><p>{error}</p><button className={button} onClick={() => window.location.reload()}>Reload Scoping</button></div>}
  </div>;
}
