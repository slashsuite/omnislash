import { useState } from "react";
import type { CostChange } from "../../../../cli/src/scoping-save-cost.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

export type SaveCost = (change: CostChange) => Promise<{ error: string | null }>;
type Props = { cost: NonNullable<ScopingView["cost"]>; save?: SaveCost | undefined };

export function ScopingCost({ cost, save }: Props) {
  const [draft, setDraft] = useState<CostChange | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = cost.canEdit && save;
  const shownRevision = editable && draft ? draft.expected : cost.revision;
  const button = "rounded-lg border border-current/20 px-4 py-2 font-medium disabled:opacity-60";
  return (
    <section aria-label="Cost estimate" className="space-y-3 rounded-lg border border-neutral-200 p-4 text-base dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="text-lg font-semibold">Cost estimate</h2>
        {shownRevision > 0 && <span className="text-sm">Revision {shownRevision}</span>}
        {editable && !draft && <button type="button" className={button + " ml-auto"}
          onClick={() => setDraft({ estimate: cost.estimate ?? "", expected: cost.revision })}>{cost.revision ? "Edit" : "Add"}</button>}
      </div>
      {editable && draft ? (
        <form className="space-y-3" onSubmit={async event => {
          event.preventDefault();
          if (saving) return;
          const { estimate } = draft;
          if (!estimate || estimate.length > 200 || estimate.trim() !== estimate || /[<>\p{Cc}]/u.test(estimate)) {
            setError("Enter 1–200 plain text characters without angle brackets, controls or surrounding spaces.");
            return;
          }
          setSaving(true);
          setError(null);
          try {
            const result = await editable(draft);
            if (result.error) setError(result.error);
            else setDraft(null);
          } catch {
            setError("Could not confirm the save. Reload Scoping before trying again.");
          } finally {
            setSaving(false);
          }
        }}>
          <label className="block">Estimated cost including currency and period
            <textarea rows={2} className="mt-1 block w-full rounded-lg border border-current/20 bg-transparent p-2"
              disabled={saving} value={draft.estimate} placeholder="ZAR 500 per month"
              onChange={event => setDraft({ ...draft, estimate: event.target.value })} />
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="flex flex-wrap gap-3">
            <button className={button} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
            <button type="button" className={button} disabled={saving}
              onClick={() => { setDraft(null); setError(null); }}>Cancel</button>
          </div>
        </form>
      ) : <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
        {cost.estimate ?? (cost.revision ? "The latest estimate is invalid." : "No cost estimate yet. The architect records the expected cost with its currency and period, such as ZAR 500 per month.")}
      </p>}
    </section>
  );
}
