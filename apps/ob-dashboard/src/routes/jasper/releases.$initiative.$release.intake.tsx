import { useState, type ComponentProps } from "react";
import { RequestForm } from "./requests.new.tsx";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { warning } from "../../lib/intake-warning.ts";
import { getIntake } from "../../server/jasper/intake.ts";

export const Route = createFileRoute("/jasper/releases/$initiative/$release/intake")({
  loader: async ({ params, location }) => {
    const view = await getIntake({ data: params });
    if (!view) throw redirect({ to: "/jasper/sign-in", search: { returnTo: location.href } });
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
      <a href={view.workspace === "test" ? "/jasper/test" : "/jasper"} className="text-blue-300 hover:underline">Jasper</a> / {initiative.key}
      <h1 className="text-3xl font-semibold">{initiative.title}</h1>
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
                  {check.pass ? <span className="text-green-300">Passed</span> : <span className="text-amber-300">Pending</span>}
                </div>
                {check.gaps.map(gap => <p key={gap}>{gap}</p>)}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
