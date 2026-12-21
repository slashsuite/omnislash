import { StatusPill } from "../../components/jasper/StatusPill.tsx";
import { useState, type ComponentProps } from "react";
import { RequestForm } from "./requests.new.tsx";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { warning } from "../../lib/intake-warning.ts";
import type { ReviewAction } from "../../../../cli/src/intake-review.ts";
import { getIntake, reviewJasperIntake } from "../../server/jasper/intake.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release/intake")({
  loader: async ({ params, location }) => {
    const view = await getIntake({ data: params });
    if (!view) throw redirect({ to: "/projects/sign-in", search: { returnTo: location.href } });
    return view;
  },
  component: Intake,
});

function Intake() {
  const router = useRouter();
  const [edit, setEdit] = useState<ComponentProps<typeof RequestForm>["edit"]>();
  const view = Route.useLoaderData();
  const params = Route.useParams();
  if (view.kind === "denied") return <p>You are not an active staff member</p>;
  if (view.kind === "missing") return <p>{`No project ${params.initiative}`}</p>;
  if (view.kind === "missingRelease") return <p>{`No release ${params.initiative} ${params.release}`}</p>;
  const { initiative, request, release, stages, sponsor, checks } = view;
  if (edit && edit.initiative === params.initiative && edit.release === params.release) {
    return <RequestForm workspace={view.workspace} edit={edit}
      onClose={async () => { await router.invalidate(); setEdit(undefined); }} />;
  }
  const panel = "space-y-5 rounded-xl border border-slate-700 bg-slate-900 p-5";
  return (
    <main className="mx-auto max-w-6xl space-y-5 px-5 py-8 text-base wrap-anywhere">
      <a href={view.workspace === "test" ? "/projects/test" : "/projects"} className="text-blue-300 hover:underline">Projects</a> / {initiative.key}
      <h1 className="text-3xl font-semibold">{initiative.title}</h1>
      {release.stage >= 2 && initiative.smoke_run_id === null && <a className="block text-blue-300 underline" href={`/projects/releases/${initiative.key}/R${release.seq}/current-process`}>Current process →</a>}
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <strong className="text-blue-300">{`Stage ${release.stage} of 7: ${stages[release.stage]}`}</strong>
        <span>{initiative.business}</span>
        {request && <span>Requested by {view.requester}</span>}
        <span>{sponsor ? `Sponsor ${sponsor}` : "No sponsor yet"}</span>
        <span>Release R{release.seq}</span>
        {request && <span>Version {request.revision}</span>}
      </div>
      <ol className="flex flex-wrap gap-1 text-sm">
        {Object.entries(stages).map(([number, label]) => (
          <li key={number} aria-current={Number(number) === release.stage ? "step" : undefined}
            className={`grow rounded-md p-2 text-center ${Number(number) === release.stage ? "bg-blue-300 text-slate-950" : "bg-slate-900"}`}>
            {number}. {label}
          </li>
        ))}
      </ol>
      <div className="grid items-start gap-5 md:grid-cols-[3fr_2fr]">
        <section className={panel}>
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold">Request</h2>
            {view.canEdit && request && <button className="cursor-pointer rounded-md bg-blue-300 px-4 py-2 font-semibold text-slate-950"
              onClick={() => setEdit({ ...params, revision: request.revision, fields: {
                title: initiative.title, business: initiative.business, problem: request.problem, whoToday: request.who_today,
                volume: request.volume, timePerItem: request.time_per_item ?? "", success: request.success, safeExample: request.safe_example,
              } })}>Edit</button>}
          </div>
          {request ? <dl className="space-y-4">
            {[
              ["Problem today", request.problem], ["People and tools", request.who_today],
              ["Estimated volume", request.volume], ["Time per item", request.time_per_item ?? "Not provided"],
              ["How to measure success", request.success], ["Safe example", request.safe_example],
            ].map(([label, value]) => (
              <div key={label}><dt className="font-semibold text-blue-300">{label}</dt>
                <dd className="whitespace-pre-wrap">{value}</dd></div>
            ))}
          </dl> : <p>No request recorded</p>}
          <p className="text-amber-200">{warning}</p>
        </section>
        <section className={panel}>
          <h2 className="text-xl font-semibold">Sponsor review</h2>
          <ul className="space-y-4">
            {checks.map(check => (
              <li key={check.id} className="border-t border-slate-700 pt-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong>{check.label}</strong>
                  <span className="ml-auto">
                    {check.pass ? <StatusPill tone="ok">Passed</StatusPill> : <StatusPill tone="wait">Pending</StatusPill>}
                  </span>
                </div>
                {check.gaps.map(gap => <p key={gap}>{gap}</p>)}
              </li>
            ))}
          </ul>
          {request && <Review key={release.id + "/" + request.revision} view={view} />}
        </section>
      </div>
    </main>
  );
}

const labels = { start_discovery: "Start discovery", send_back: "Send back", reject: "Reject" };
const field = "mt-1 block w-full min-w-0 rounded-md border border-slate-600 bg-slate-800 p-2";
const button = "cursor-pointer rounded-md bg-blue-300 px-4 py-2 font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50";
type IntakeData = Extract<NonNullable<Awaited<ReturnType<typeof getIntake>>>, { kind: "ok" }>;

function Review({ view }: { view: IntakeData }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const { request, release, history, overlap, budget, decisions } = view;
  const params = Route.useParams();
  if (!request) return null;
  const revision = request.revision;
  async function save(action: ReviewAction) {
    setBusy(true);
    setError("");
    try {
      const result = await reviewJasperIntake({ data: { ...params, workspace: view.workspace, revision, action } });
      if (!result) setError("Sign in again to review this request.");
      else if ("error" in result) setError(result.error);
      await router.invalidate();
    } catch {
      setError("Could not confirm the save. Reload before trying again.");
    } finally {
      setBusy(false);
    }
  }
  return <>
    {view.hold && <p role="alert">An open hold needs information officer review before you can continue.</p>}
    <fieldset disabled={busy} className="min-w-0 space-y-5 border-t border-slate-700 pt-4">
      {overlap && <div>
        <p>Checked by {view.checker} on {overlap.checked_on} · Due {overlap.due_on}</p>
        {overlap.matches.map(m => <p key={m.id}>{m.kind} {m.target} · {m.note} ({m.decision ?? "Open"})</p>)}
      </div>}
      {view.canCheck && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void save({ type: "check", checkedOn: String(data.get("checkedOn")), dueOn: String(data.get("dueOn")) });
      }}>
        <label>Check date<input className={field} required type="date" name="checkedOn" /></label>
        <label>Due date<input className={field} required type="date" name="dueOn" /></label>
        <button className={button}>Record overlap check</button>
      </form>}
      {view.canCheck && overlap && <form key={overlap.id + "/" + overlap.matches.length} className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void save({ type: "match", checkId: overlap.id, kind: data.get("kind") === "project" ? "project" : "capability",
          target: String(data.get("target")), note: String(data.get("note")), recordedOn: String(data.get("recordedOn")) });
      }}>
        <label>Match type<select className={field} name="kind">
          <option value="project">Project</option><option value="capability">Capability</option>
        </select></label>
        <label>Match key<input required className={field} name="target" /></label>
        <label>Match note<textarea required className={field} name="note" /></label>
        <label>Recorded on<input required type="date" min={overlap.checked_on} className={field} name="recordedOn" /></label>
        <button className={button}>Add match</button>
      </form>}
      {budget && <p>Discovery budget · {budget.value}</p>}
      {view.canBudget && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        void save({ type: "budget", value: String(new FormData(event.currentTarget).get("budget")) });
      }}>
        <label>Discovery budget<textarea required className={field} name="budget" defaultValue={budget?.value} /></label>
        <button className={button}>Save budget</button>
      </form>}
      {decisions.length > 0 && <div className="space-y-3">
        <label>Reason (required to send back or reject)
          <textarea className={field} value={reason} onChange={event => setReason(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2">
          {decisions.map(type => <button key={type} className={button}
            disabled={type === "start_discovery" ? view.checks.some(c => !c.pass) : !reason.trim()}
            onClick={() => void save({ type, reason })}>{labels[type]}</button>)}
        </div>
      </div>}
    </fieldset>
    {error && <p role="alert" className="text-red-300">{error}</p>}
    <h3 className="font-semibold">Decision history</h3>
    {!history.length && <p>No decision recorded</p>}
    {history.map(item => <div key={item.revision}>
      <strong>Version {item.revision} · {labels[item.outcome]}</strong>
      <p>Signed by {item.signer} at {item.signed_at}</p>
      {item.reason && <p>{item.reason}</p>}
      {item.outcome === "send_back" && item.revision === revision && <p>Waiting for the requester to edit and save a new version.</p>}
    </div>)}
    {release.state === "closed" && <p>Release closed</p>}
  </>;
}
