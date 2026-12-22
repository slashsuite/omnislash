import { useState } from "react";
import type { BaselineAction, baselineView } from "../../../../cli/src/baseline.ts";
type Totals = Extract<BaselineAction, { type: "totals" }>;
const button = "rounded-lg bg-blue-300 px-4 py-2 font-semibold text-slate-950 disabled:opacity-50";
const field = "mt-1 block w-full rounded border border-slate-600 bg-slate-950 p-2";
export function Baseline({
  baseline: b,
  canEdit,
  canApprove,
  canAgree,
  save,
}: {
  baseline: Awaited<ReturnType<typeof baselineView>>;
  canEdit: boolean;
  canApprove: boolean;
  canAgree: boolean;
  save: (action: BaselineAction) => Promise<string>;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function send(action: BaselineAction) {
    setBusy(true);
    try {
      setError(await save(action));
    } finally {
      setBusy(false);
    }
  }
  const e = b.evidence;
  function command(type: Exclude<BaselineAction["type"], "totals">, label: string) {
    return (
      <button className={button} disabled={busy} onClick={() => send({ type })}>
        {label}
      </button>
    );
  }
  return (
    <section className="space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-5">
      <h2 className="text-xl font-semibold">Baseline · Version {b.version.revision}</h2>
      <strong>{b.next}</strong>
      <h3 className="font-semibold">SR-1 · Restricted timing sample</h3>
      <p>
        Only the PM and business owner may read the restricted sample and backup. Case timings are needed to measure the
        team under s11(1)(f). Brief staff before collection. Ask the PM for access or correction across both copies.
        Stop use during a dispute and notify staff before resuming. Refer objections to the information officer.
      </p>
      <p>
        Use ends at cancellation, closure or 90 days after agreement, whichever comes first. The information officer
        tracks deletion of both copies.
      </p>
      {b.approvedOn && <p>Approved {b.approvedOn}</p>}
      {b.firstUse && <p>First collection {b.firstUse}</p>}
      {canEdit && !b.version.staff && command("record", "Record SR-1")}
      {canApprove && !!b.version.staff && !b.approvedOn && command("approve", "Approve SR-1")}
      {canEdit && b.allowed && !b.firstUse && command("collect", "Start collection today")}
      {e && (
        <div className="rounded-lg bg-slate-950 p-4">
          <p className="text-2xl font-semibold">{e.median} min per case · team median</p>
          <p>
            {e.cases} cases across {e.people} people · {e.method}
          </p>
          <p>
            Source · {e.source} · Measured by {e.measuredBy}
          </p>
        </div>
      )}
      {canEdit && b.allowed && b.firstUse && (
        <form
          aria-label="Team totals"
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const f = new FormData(event.currentTarget);
            void send({
              type: "totals",
              cases: Number(f.get("cases")),
              people: Number(f.get("people")),
              median: Number(f.get("median")),
              method: f.get("method") as Totals["method"],
              source: f.get("source") as Totals["source"],
              measuredBy: f.get("measuredBy") as Totals["measuredBy"],
            });
          }}
        >
          <p>Team totals only. Saving a correction starts a new version and requires both signatures again.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["cases", "Cases"],
                ["people", "People sampled"],
                ["median", "Median minutes per case"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  className={field}
                  required
                  type="number"
                  name={key}
                  min={key === "median" ? 0.01 : 2}
                  step={key === "median" ? 0.01 : 1}
                  max={key === "median" ? 1440 : 1000000}
                  defaultValue={e?.[key]}
                />
              </label>
            ))}
            {(
              [
                ["method", "Method", ["Timed cases", "Register timestamps"]],
                ["source", "Source", ["Work register", "Team timing log"]],
                ["measuredBy", "Measured by", ["PM with team", "Process team"]],
              ] as const
            ).map(([key, label, options]) => (
              <label key={key}>
                {label}
                <select className={field} name={key} defaultValue={e?.[key]}>
                  {options.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <button type="submit" className={button} disabled={busy}>
            Save team totals
          </button>
        </form>
      )}
      {!b.owner && b.gaps.map((gap) => <p key={gap}>{gap === "Baseline needs measuredBy" ? "Baseline needs measured by" : gap}</p>)}
      {b.pm && (
        <p>
          PM signed version {b.version.revision} at {b.pm}
        </p>
      )}
      {b.owner && <p>Business owner agreed at {b.owner}</p>}
      {canEdit && b.ready && !b.pm && command("sign", "Sign baseline")}
      {canAgree && b.ready && b.pm && !b.owner && command("agree", "Agree baseline")}
      {error && (
        <p role="alert">
          {error}{" "}
          <button className="underline" onClick={() => window.location.reload()}>
            Reload evidence
          </button>
        </p>
      )}
    </section>
  );
}
