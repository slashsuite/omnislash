import { Button } from "@slashsuite/ui-react";
import { useState } from "react";
import type { StaffRuleChange } from "../../../../cli/src/scoping-staff-rules.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";
import { StatusPill } from "./StatusPill.tsx";

export type SaveStaffRule = (change: StaffRuleChange) => Promise<{ error: string | null }>;
type Rules = NonNullable<ScopingView["staffRules"]>;
type Card = Extract<Rules, { available: true }>["sr4"];
const fields = ["purpose", "reason", "readers", "notice", "access", "correction", "restriction"] as const;
const label = (name: string) => name[0]!.toUpperCase() + name.slice(1);
const field = "block min-h-11 w-full min-w-0 rounded border border-current/30 bg-transparent p-2 text-base";

function Declaration({ card, submit, busy }: { card: Card; submit: (change: StaffRuleChange) => void; busy: boolean }) {
  const [choice, choose] = useState("");
  const [date, setDate] = useState("");
  const [confirmed, confirm] = useState(false);
  const { revision } = card;
  return <>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (choice === "unused") return submit({ rule: "SR-4", revision, action: "unused" });
      if (choice !== "used") return;
      const data = new FormData(event.currentTarget);
      const policy = Object.fromEntries(fields.map(key => [key, String(data.get(key))])) as Record<typeof fields[number], string>;
      submit({ rule: "SR-4", revision, action: "record", policy });
    }}>
      <fieldset disabled={busy}>
        <legend className="font-medium">Will you use checker records?</legend>
        {["unused", "used"].map(value => <label key={value} className="flex min-h-11 items-center gap-2">
          <input type="radio" name="use" required value={value} onChange={() => choose(value)} />
          {value === "used" ? "Used" : "Not used"}
        </label>)}
      </fieldset>
      {choice === "used" && <>
        <p>Lawful ground: s11(1)(f)</p>
        {fields.map(key => <label className="block" key={key}>{label(key)}
          <textarea className={field} name={key} required maxLength={500} />
        </label>)}
      </>}
      {choice && <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>Save SR-4</Button>
        <Button type="reset" disabled={busy} onClick={() => choose("")}>Cancel</Button>
      </div>}
    </form>
    {card.canSetDate && !choice && <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (confirmed && date) submit({ rule: "SR-4", revision, action: "date", applicationEnd: date });
    }}>
      <label className="block">Application end date
        <input className={field} type="date" required value={date} onChange={event => {
          setDate(event.target.value);
          confirm(false);
        }} />
      </label>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" required disabled={!date} checked={confirmed} onChange={event => confirm(event.target.checked)} />
        You can set this date only once. If the package is not frozen by this date, check 8 fails.
      </label>
      <Button type="submit" disabled={!confirmed || busy}>Set end date</Button>
      {!confirmed && <p className="text-sm">Choose and confirm the date first.</p>}
    </form>}
  </>;
}

export function ScopingStaffRules({ header, rules, save }: {
  header: Pick<ScopingView["header"], "initiative" | "release">; rules: Rules; save?: SaveStaffRule | undefined;
}) {
  const [busy, pending] = useState(false);
  const [error, report] = useState<string | null>(null);
  if (!rules.available) return <p>The staff rules could not be read. Reload Scoping.</p>;
  const { sr1, sr4, io, pm } = rules;
  async function submit(change: StaffRuleChange) {
    if (!save || busy) return;
    pending(true);
    try {
      report((await save(change)).error);
    } catch {
      report("Could not confirm the save. Reload Scoping before trying again.");
    } finally {
      pending(false);
    }
  }
  return <div className="min-w-0 space-y-4 text-base wrap-anywhere [&_button]:min-h-11 [&_button]:whitespace-normal [&_button]:text-base">
    {[sr1, sr4].map(card => <article key={card.rule} aria-label={card.rule} className="min-w-0 space-y-3 rounded-lg border border-current/20 p-3">
      <h4 className="font-semibold">{card.rule} · {card === sr1 ? "Timing sample" : "Checker records"}</h4>
      <StatusPill tone={card.completedOn || (card.approvedOn && !card.expired) ? "ok" : "wait"}>{card.state}</StatusPill>
      {card.applicability !== "unknown" && <p>{card.applicability === "unused" ? "Not used" : "Used"}</p>}
      {card.approvedOn && <p>Approved on {card.approvedOn}{card.solo && " · Solo sign-off"}</p>}
      {card.endsOn && <p>{card === sr1 ? "Use ends" : "Application end date"}: {card.endsOn}</p>}
      {card.completedOn && <p>Deletion confirmed on {card.completedOn}</p>}
      <p>Next: {card.next}</p>
      {card === sr1 ? <>
        {!sr1.approvedOn && !sr1.expired && <a className="inline-flex min-h-11 items-center underline"
          href={`/projects/releases/${header.initiative}/${header.release}/current-process`}>Current process</a>}
        {io && sr1.expired && !sr1.completedOn && <>
          <p>Confirm only after the copy is deleted. OmniSlash does not delete files.</p>
          {sr1.copies.map(copy => copy.deleted ? <p key={copy.number}>Copy {copy.number} confirmed</p>
            : <div key={copy.number}><Button disabled={!save || busy || !sr1.canConfirmDeletion}
              onClick={() => submit({ rule: "SR-1", revision: sr1.revision, action: "delete", copy: copy.number })}>
              Confirm deletion of copy {copy.number}</Button></div>)}
          {sr1.deletionReason && <p className="text-sm">{sr1.deletionReason}</p>}
        </>}
      </> : <>
        {sr4.policy && <dl>{(["ground", ...fields] as const).map(key => <div key={key} className="mb-2">
          <dt className="text-sm font-medium">{key === "ground" ? "Lawful ground" : label(key)}</dt>
          <dd className="whitespace-pre-wrap">{sr4.policy?.[key]}</dd>
        </div>)}</dl>}
        {sr4.expired && <p>SR-4 expired on {sr4.endsOn}. It cannot be renewed here.</p>}
        {pm && sr4.canRecord && save && <Declaration key={sr4.revision} card={sr4} submit={submit} busy={busy} />}
        {io && !sr4.approvedOn && !sr4.expired && <>
          <p>To ask for a change, contact the PM.</p>
          <Button disabled={busy || !save || !sr4.canApprove} onClick={() => submit({ rule: "SR-4", revision: sr4.revision, action: "approve" })}>Approve SR-4</Button>
          {sr4.approveReason && <p className="text-sm">{sr4.approveReason}</p>}
        </>}
      </>}
    </article>)}
    {busy && <p role="status">Saving…</p>}
    {error && <div role="alert">{error} <Button onClick={() => window.location.reload()}>Reload Scoping</Button></div>}
  </div>;
}
