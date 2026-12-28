import { Button } from "@slashsuite/ui-react";
import { CheckDeadline } from "../../components/jasper/CheckDeadline.tsx";
import { TicketMarkdown } from "../../../../../platform/dashboard-kit/src/components/TicketMarkdown.tsx";
import { CheckAction, CheckSummary } from "../../components/jasper/CheckActions.tsx";
import { checkActions } from "../../lib/check-actions.ts";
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
  const { initiative, request, release, checks } = view;
  const actions = checkActions("intake", checks, { ...view.checkContext, hold: view.hold });
  if (edit && edit.initiative === params.initiative && edit.release === params.release) {
    return <RequestForm workspace={view.workspace} edit={edit}
      onClose={async () => { await router.invalidate(); setEdit(undefined); }} />;
  }
  const panel = "space-y-5 rounded-lg border border-current/20 p-5";
  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 md:grid-cols-[3fr_2fr]">
        <section className={`min-w-0 ${panel}`}>
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold">Request</h2>
            {view.canEdit && request && <Button
              onClick={() => setEdit({ ...params, revision: request.revision, fields: {
                title: initiative.title, business: initiative.business, problem: request.problem, whoToday: request.who_today,
                volume: request.volume, timePerItem: request.time_per_item ?? "", success: request.success, safeExample: request.safe_example,
              } })}>Edit</Button>}
          </div>
          {request ? <dl className="space-y-4">
            {([
              ["Problem today", request.problem, true], ["People and tools", request.who_today, true],
              ["Estimated volume", request.volume], ["Time per item", request.time_per_item ?? "Not provided"],
              ["How to measure success", request.success, true], ["Safe example", request.safe_example, true],
            ] as const).map(([label, value, markdown]) => (
              <div key={label}><dt className="font-semibold">{label}</dt>
                {markdown ? <dd className="text-base"><TicketMarkdown body={value} /></dd>
                  : <dd className="whitespace-pre-wrap wrap-anywhere">{value}</dd>}</div>
            ))}
          </dl> : <p>No request recorded</p>}
          <p>{warning}</p>
        </section>
        <section className={panel}>
          <h2 className="text-xl font-semibold">Intake review</h2>
          <CheckSummary summary={actions.summary} />
          <ul className="space-y-4">
            {actions.rows.map(({ check, action }) => (
              <li key={check.id} className="border-t border-current/20 pt-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong>{check.label}</strong>
                  <span className="ml-auto">
                    {check.pass ? <StatusPill tone="ok">Passed</StatusPill> : <StatusPill tone="wait">Pending</StatusPill>}
                  </span>
                </div>
                {check.id === "discovery" && <a className="inline-flex min-h-11 items-center underline"
                  href={`/projects/releases/${params.initiative}/${params.release}/popia`}>Open POPIA items</a>}
                <CheckDeadline deadlines={view.deadlines} check={check} />
                <CheckAction row={{ check, action }} names={view.checkContext?.names} />
              </li>
            ))}
          </ul>
          {request && <Review key={release.id + "/" + request.revision} view={view} />}
        </section>
      </div>
    </div>
  );
}

const labels = { start_discovery: "Start discovery", send_back: "Send back", reject: "Reject" };
const field = "mt-1 block w-full min-w-0 rounded-md border border-current/20 bg-current/5 p-2";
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
    {view.hold && <p role="alert">Text on this release is held for review. No page can release this hold yet. Ask an administrator.</p>}
    <fieldset disabled={busy} className="min-w-0 space-y-5 border-t border-current/20 pt-4">
      {overlap && <div>
        <p>Checked by {view.checker} on {overlap.checked_on} · Due {overlap.due_on}</p>
        {overlap.matches.map(m => <p key={m.id}>
          {m.kind} {m.target} · {m.note}{m.decision != null
            ? ` (${m.decision})`
            : " · Not decided. No page can record this decision yet. It does not stop Start discovery."}
        </p>)}
      </div>}
      {view.canCheck && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void save({ type: "check", checkedOn: String(data.get("checkedOn")), dueOn: String(data.get("dueOn")) });
      }}>
        <label>Check date<input className={field} required type="date" name="checkedOn" /></label>
        <label>Due date<input className={field} required type="date" name="dueOn" /></label>
        <Button type="submit">Record overlap check</Button>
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
        <Button type="submit">Add match</Button>
      </form>}
      {budget && <p>Discovery budget · {budget.value}</p>}
      {view.canBudget && <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        void save({ type: "budget", value: String(new FormData(event.currentTarget).get("budget")) });
      }}>
        <label>Discovery budget<textarea required className={field} name="budget" defaultValue={budget?.value} /></label>
        <Button type="submit">Save budget</Button>
      </form>}
      {decisions.length > 0 && <div className="space-y-3">
        {decisions.some(type => type !== "start_discovery") && <label>Reason (required to send back or reject)
          <textarea className={field} value={reason} onChange={event => setReason(event.target.value)} />
        </label>}
        <div className="flex flex-wrap gap-2">
          {decisions.map(type => <Button key={type} size="lg"
            disabled={type === "start_discovery" ? view.checks.some(c => !c.pass) : !reason.trim()}
            onClick={() => void save({ type, reason })}>{labels[type]}</Button>)}
        </div>
        {decisions.includes("start_discovery") && view.checks.some(c => !c.pass) &&
          <p>Start discovery opens when all four checks pass.</p>}
      </div>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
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
