import { useState } from "react";
import type { ConditionsChange } from "../../../../cli/src/scoping-save-conditions.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

export type SaveConditions = (change: ConditionsChange) => Promise<{ error: string | null }>;
type Props = { conditions: NonNullable<ScopingView["conditions"]>; save?: SaveConditions | undefined };
const stages = ["Staff with fake data", "Pilot", "All users", "Retire the old way"];
const labels: Record<string, string> = {
  "0-fixtures": "Isolate fake fixtures",
  "0-testers": "Name the testers",
  "0-sr2-notice": "Obtain IO approval for SR-2 and send the staff notice before step 0",
  "0-refuse-uploads": "Refuse real uploads",
  "1-acceptance": "Pass pilot acceptance checks",
  "1-fallback-rehearsal": "Link fallback rehearsal evidence",
  "1-access": "Pass the pilot access rule",
  "1-no-open-harm": "Confirm no open harm report before pilot",
  "2-acceptance": "Pass acceptance checks for all users",
  "2-no-harm-week": "Complete seven days without a harm report",
  "2-reconciliation": "Pass pre-cutover reconciliation",
  "2-access": "Pass the access rule for all users",
  "3-valid-step-two": "Confirm step 2 is still valid",
  "3-reconciliation": "Pass retirement reconciliation",
  "3-no-open-harm": "Confirm no open harm report before retirement",
};
const fields = [["owner", "Owner"], ["evidence", "Evidence"], ["passRule", "Pass rule"], ["validity", "Validity"]] as const;
const button = "rounded-lg border border-current/20 px-4 py-2 font-medium disabled:opacity-60";

export function ScopingConditions({ conditions, save }: Props) {
  const [draft, setDraft] = useState<ConditionsChange | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editable = conditions.available && conditions.canEdit && save;
  const editing = editable && draft;
  const shownRevision = editing ? editing.expected : conditions.revision;
  const rows = editing ? editing.rows : conditions.rows;
  function cancel() {
    setDraft(null);
    setError(null);
  }
  async function submit() {
    if (!editable || !draft || saving) return;
    const values = rows.flatMap(row => fields.map(([field]) => row[field]));
    if (!values.some(Boolean)) return setError("Fill in at least one field to save a draft.");
    if (values.some(v => v.length > 300 || v.trim() !== v || /[<>\p{Cc}]/u.test(v)))
      return setError("Use up to 300 plain text characters per field without angle brackets, controls or surrounding spaces.");
    setSaving(true);
    setError(null);
    try {
      const result = await editable(draft);
      if (result.error) setError(result.error);
      else cancel();
    } catch {
      setError("Could not confirm the save. Reload Scoping before trying again.");
    } finally {
      setSaving(false);
    }
  }
  return <section aria-label="Rollout conditions" className="space-y-3 rounded-lg border border-neutral-200 p-4 text-base [overflow-wrap:anywhere] dark:border-neutral-800">
    <div className="flex flex-wrap items-baseline gap-3">
      <h2 className="text-lg font-semibold">Rollout conditions</h2>
      {shownRevision > 0 && <span className="text-sm">Revision {shownRevision}</span>}
      {editable && !editing && <button className={button + " ml-auto"} type="button"
        onClick={() => setDraft({ expected: conditions.revision, rows })}>{conditions.revision ? "Edit" : "Add"}</button>}
    </div>
    <p>Describe how each rule will be checked. Saving a plan grants no approval or access.</p>
    {!conditions.available ? <p role="alert">Pack links unavailable. Check the pack and reload Scoping.</p> : <>
      {!conditions.current && <p>{conditions.revision
        ? "The latest plan is invalid or pack links changed. Review the current rules and save a new revision."
        : "No conditions yet. The PM records an owner, evidence, a pass rule and how long it stays valid for each rule below."}</p>}
      {stages.map((stage, step) => {
        const group = rows.filter(row => row.step === step);
        const complete = group.filter(row => fields.every(([field]) => row[field])).length;
        return <details key={stage} className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
          <summary className="cursor-pointer font-medium">Step {step} · {stage} <span className="text-sm">{complete}/{group.length} complete</span></summary>
          {group.map(row => <fieldset key={row.key} className="min-w-0 space-y-3">
            <legend className="font-medium">{row.binding ? row.key : labels[row.key]}</legend>
            {row.binding && <p className="text-sm">Document {row.binding.document} · version {row.binding.version} · Must exist before real access</p>}
            <div className="grid gap-3 md:grid-cols-2">
              {fields.map(([field, label]) => editing ?
                <label key={field}>{label}
                  <textarea className="mt-1 block w-full rounded-lg border border-current/20 bg-transparent p-2" rows={2} disabled={saving}
                    value={row[field]} onChange={event => setDraft({ ...editing,
                      rows: rows.map(r => r === row ? { ...r, [field]: event.target.value } : r) })} />
                </label> :
                <div key={field}><div className="text-sm text-neutral-600 dark:text-neutral-400">{label}</div><p>{row[field] || "—"}</p></div>)}
            </div>
          </fieldset>)}
        </details>;
      })}
      {editing && <>
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-3">
          <button type="button" className={button} disabled={saving} onClick={submit}>{saving ? "Saving…" : "Save"}</button>
          <button type="button" className={button} disabled={saving} onClick={cancel}>Cancel</button>
        </div>
      </>}
    </>}
  </section>;
}
