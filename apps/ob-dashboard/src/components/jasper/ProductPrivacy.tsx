import { useState } from "react";
import type { PrivacyChange } from "../../../../cli/src/scoping-save-privacy.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

export type SavePrivacy = (change: PrivacyChange) => Promise<{ error: string | null }>;
type Props = { privacy: NonNullable<ScopingView["productPrivacy"]>; save?: SavePrivacy | undefined };
const labels = { yes: "Yes", no: "No", unsure: "Unsure" };

export function ProductPrivacy({ privacy, save }: Props) {
  const [draft, setDraft] = useState<PrivacyChange>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = privacy.answer ? labels[privacy.answer] : privacy.revision ? "Unresolved" : "Unanswered";
  return <section aria-label="Product privacy" className="space-y-2 rounded-lg border border-current/20 p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-semibold">Product privacy</h3>
      <p role="status" className="text-sm">Current answer: {current}</p>
    </div>
    <p className="max-w-prose">{privacy.reminder}</p>
    {privacy.held && <p>This answer is held for review.</p>}
    {privacy.canEdit && save && <form onSubmit={async event => {
      event.preventDefault();
      if (!draft || saving) return;
      setSaving(true);
      setError(null);
      try {
        const result = await save(draft);
        if (result.error) setError(result.error);
        else setDraft(undefined);
      } catch {
        setError("Could not confirm the save. Reload Scoping before trying again.");
      } finally {
        setSaving(false);
      }
    }}>
      <fieldset disabled={saving} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <legend className="sr-only">Product privacy answer</legend>
        {(["yes", "no", "unsure"] as const).map(answer =>
          <label key={answer} className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name="privacy" className="size-4" checked={(draft?.answer ?? privacy.answer) === answer}
              onChange={() => {
                setError(null);
                setDraft({ answer, version: draft?.version ?? privacy.version });
              }} />
            {labels[answer]}
          </label>)}
        <button className="min-h-11 rounded-lg border border-current/20 px-4 font-medium disabled:opacity-60"
          disabled={!draft || draft.answer === privacy.answer}>{saving ? "Saving…" : "Save answer"}</button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>}
  </section>;
}
