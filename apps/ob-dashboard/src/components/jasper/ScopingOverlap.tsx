import { useState } from "react";
import type { OverlapChange } from "../../../../cli/src/scoping-save-overlap.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

export type SaveOverlap = (change: OverlapChange) => Promise<{ error: string | null }>;
type Props = { review: NonNullable<ScopingView["overlap"]>; save?: SaveOverlap | undefined };

export function ScopingOverlap({ review, save }: Props) {
  const [confirmed, setConfirmed] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <section aria-label="PM overlap" className="space-y-3 rounded-lg border border-neutral-200 p-4 text-base dark:border-neutral-800">
      <h2 className="text-lg font-semibold">PM overlap</h2>
      {review.checkedOn && <p className="text-sm">Last check {review.checkedOn}{review.dueOn && " · Due " + review.dueOn}</p>}
      <p>{review.reason ?? "Review covers the current scope."}</p>
      {!review.checkedOn && <p>The PM compares this scope with other projects, confirms the result here and sets the next review date.</p>}
      {review.canEdit && save && (
        <form noValidate className="space-y-3" onSubmit={async event => {
          event.preventDefault();
          if (saving) return;
          if (!confirmed) return setError("Confirm your manual review first.");
          if (!dueOn || dueOn < review.today) return setError("Choose today or later (UTC).");
          setSaving(true);
          setError(null);
          try {
            const result = await save({ confirmed, dueOn, expected: review.expected, fingerprint: review.fingerprint });
            setError(result.error);
            if (!result.error) {
              setConfirmed(false);
              setDueOn("");
            }
          } catch {
            setError("Could not confirm the save. Reload Scoping before trying again.");
          } finally {
            setSaving(false);
          }
        }}>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-1 size-4 shrink-0" disabled={saving} checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)} />
            I manually reviewed the current scope for overlap and found no outstanding matches.
          </label>
          <label className="flex flex-wrap items-center gap-3">Next review due (UTC)
            <input type="date" className="min-w-0 rounded-lg border border-current/20 bg-transparent p-2 dark:scheme-dark"
              min={review.today} disabled={saving} value={dueOn} onChange={event => setDueOn(event.target.value)} />
          </label>
          {error && <p role="alert">{error} {error.includes("Reload") &&
            <button type="button" className="underline" onClick={() => window.location.reload()}>Reload</button>}</p>}
          <button disabled={saving} className="rounded-lg border border-current/20 px-4 py-2 font-medium disabled:opacity-60">
            {saving ? "Saving…" : "Record review"}
          </button>
        </form>
      )}
    </section>
  );
}
