import { useState } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";
import type { PlanChange } from "../../../../cli/src/scoping-save-plans.ts";

type Plans = NonNullable<ScopingView["plans"]>;
export type SavePlan = (change: PlanChange) => Promise<{ error: string | null }>;
type Props = { plans: Plans; save?: SavePlan | undefined };
const labels = {
  fallback: {
    action: "Fallback action", level: "Level", afterStepThree: "After step three", owner: "Fallback owner email",
  },
  incident: {
    responsibleParty: "Responsible party", io: "Information officer", deputyIo: "Deputy information officer",
    operator: "Operator", contain: "Containment", preserveEvidence: "Preserve evidence",
    routeToIo: "Route to information officer", noticeDecision: "Notice decision",
  },
} satisfies { [K in PlanChange["kind"]]: Record<keyof NonNullable<Plans[K]>, string> };

export function ScopingPlans(props: Props) {
  return <>
    <PlanSection {...props} kind="fallback" title="Fallback plan" />
    <PlanSection {...props} kind="incident" title="Incident response" />
  </>;
}

function PlanSection({ plans, save, kind, title }: Props & { kind: PlanChange["kind"]; title: string }) {
  const current: Record<string, string> | null = plans[kind];
  const revision = plans[`${kind}Revision`];
  const [draft, setDraft] = useState<PlanChange | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields = Object.entries(labels[kind]);
  const button = "rounded border border-current/20 px-4 py-2 font-medium disabled:opacity-60";
  const editable = plans.canEdit && save;
  const shownRevision = editable && draft ? draft.expected : revision;
  return (
    <section aria-label={title} className="space-y-3 border-t border-neutral-200 pt-6 text-base dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {shownRevision > 0 && <span className="text-sm">Revision {shownRevision}</span>}
        {editable && !draft && <button type="button" className={button + " ml-auto"}
          onClick={() => setDraft({ kind, expected: revision, plan: { ...current } })}>{revision ? "Edit" : "Add"}</button>}
      </div>
      {editable && draft ? (
        <form className="space-y-4" onSubmit={async event => {
          event.preventDefault();
          if (saving) return;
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
          <fieldset disabled={saving} className="grid min-w-0 gap-4 sm:grid-cols-2">
            {fields.map(([name, label]) => {
              const control = {
                required: true, value: draft.plan[name] ?? "",
                className: "mt-1 block w-full rounded border border-current/20 bg-transparent p-2",
                onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                  setDraft({ ...draft, plan: { ...draft.plan, [name]: e.target.value } }),
              };
              return <label key={name} className="min-w-0">{label}
                {name === "owner" ? <input type="email" {...control} /> : <textarea rows={2} {...control} />}
              </label>;
            })}
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <div className="flex gap-3">
            <button className={button} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
            <button type="button" className={button} disabled={saving}
              onClick={() => { setDraft(null); setError(null); }}>Cancel</button>
          </div>
        </form>
      ) : current ? (
        <dl className="grid gap-4 sm:grid-cols-2">
          {fields.map(([name, label]) => <div key={name} className="min-w-0">
            <dt className="text-sm text-neutral-600 dark:text-neutral-400">{label}</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{current[name]}</dd>
          </div>)}
        </dl>
      ) : <p>{revision ? "The latest plan is invalid." : kind === "fallback"
        ? "No fallback plan yet. The PM records what staff do when the app is down and who owns that plan."
        : "No incident plan yet. The PM records who responds, how to contain the incident and who decides on notices."}</p>}
    </section>
  );
}
