import { CheckGaps } from "../../components/jasper/CheckActions.tsx";
import { ProjectEmpty } from "../../components/jasper/ProjectEmpty.tsx";
import { StatusPill } from "../../components/jasper/StatusPill.tsx";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { getScopedGate, refuseScopedGate } from "../../server/jasper/gate.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release/gate")({
  loader: ({ params }) => getScopedGate({ data: { initiative: params.initiative, release: params.release } }),
  gcTime: 0,
  component: ScopedGate,
});

type View = Extract<Awaited<ReturnType<typeof getScopedGate>>, { kind: "gate" }>;

const GROUP_TITLES: Record<string, string> = {
  scope: "Scope", requirement: "Requirements", criterion: "Acceptance criteria", question: "Questions", risk: "Risks",
};
const DECISIONS: Record<string, string> = { cleared: "Cleared", not_applicable: "Not applicable", adverse: "Adverse" };

function ScopedGate() {
  const view = Route.useLoaderData();
  const [returned, setReturned] = useState(false);
  const shell = "space-y-8";
  if (!view) return <div className={shell}>This page is not available to you.</div>;
  const base = "/projects/releases/" + (view.kind === "early" ? view.id : view.release.id);
  const overview = { href: base, label: "Open Overview" };
  if (view.kind === "early") {
    const { checks, stage, stageName, state } = view;
    return <ProjectEmpty title="This release is not at the Scoped gate."
      link={checks ? { href: base + "/scoping", label: "Open Scoping" } : state !== "active" ? overview : undefined}>
      <p>It is at stage {stage}: {stageName}.</p>
      {state !== "active" && <p>This release is {state}. Only active releases can reach the gate.</p>}
      {checks && <>
        <p>The PM prepares the plan in Scoping. Freezing it saves a fixed copy of the scope, requirements,
          acceptance criteria, questions, risks and POPIA decisions for review.</p>
        <h3 className="font-semibold">{checks.filter(check => check.pass).length} of {checks.length} checks pass</h3>
        <ul className="divide-y divide-current/20">
          {checks.map(check => <li key={check.label} className="flex justify-between gap-3 py-2">
            <span>{check.label}</span>
            {check.pass ? <StatusPill tone="ok">Pass</StatusPill>
              : !check.recorded ? <StatusPill tone="todo">Not recorded</StatusPill>
              : <StatusPill tone="wait">Pending</StatusPill>}
          </li>)}
        </ul>
      </>}
    </ProjectEmpty>;
  }
  const { release, snapshot } = view;
  return (
    <div className={shell}>
      {snapshot && (
        <p>
          Snapshot S-{snapshot.n}, frozen by {snapshot.frozen_by}{" "}
          <time className="text-sm" dateTime={snapshot.frozen_at}>{snapshot.frozen_at.slice(0, 10)}</time>
        </p>
      )}
      {returned && <p role="status" className="font-semibold">Returned to Scoping.</p>}
      {!view.atGate ? (
        <ProjectEmpty title="This release is not at the Scoped gate." link={overview}>
          <p>It is at stage {release.stage}: {release.stage_name}.</p>
          <p>Review is only available at stage 4 while the release is active.</p>
        </ProjectEmpty>
      ) : !snapshot ? (
        <ProjectEmpty title="No frozen snapshot yet." link={overview}>
          <p>Review requires a frozen copy of the plan. No package is available for this release.</p>
        </ProjectEmpty>
      ) : (
        <GateBody view={view} snapshot={snapshot} onRefused={() => setReturned(true)} />
      )}
    </div>
  );
}

function GateBody({ view, snapshot, onRefused }: {
  view: View; snapshot: NonNullable<View["snapshot"]>; onRefused: () => void;
}) {
  return (
    <>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Checks</h2>
        <ul className="divide-y divide-current/20 rounded border border-current/20">
          {view.checks.map(check => (
            <li key={check.id} className="space-y-1 p-3">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-medium">{check.label}</span>
                <span className="ml-auto">
                  {check.state === "pass" ? <StatusPill tone="ok">Pass</StatusPill>
                    : check.state === "not_recorded" ? <StatusPill tone="todo">Not recorded</StatusPill>
                    : <StatusPill tone="hot">Gaps</StatusPill>}
                </span>
              </div>
              <CheckGaps gaps={check.gaps} list />
              {check.note && <p>{check.note}</p>}
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">Frozen items</h2>
        <details className="space-y-3">
          <summary className="cursor-pointer">Show {view.groups.reduce((sum, group) => sum + group.items.length, 0)} items</summary>
          {view.groups.filter(group => group.items.length > 0).map(group => (
            <div key={group.kind} className="space-y-1">
              <h3 className="font-semibold">{GROUP_TITLES[group.kind]}</h3>
              <ul>
                {group.items.map(item => (
                  <li key={item.key} className="break-words">
                    <span className="font-mono">{item.key}</span> {item.title}
                    {group.kind === "scope" && <> ({item.scope_state === "in" ? "In" : item.scope_state === "out" ? "Out" : "Not set"})</>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">POPIA checked summary</h2>
        <details className="space-y-3">
          <summary className="cursor-pointer">Show {view.popia.length} checks</summary>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr><th className="p-2">Check</th><th className="p-2">Applies</th><th className="p-2">Decision</th><th className="p-2">Decided</th></tr>
              </thead>
              <tbody>
                {view.popia.map(row => (
                  <tr key={row.key} className="border-t border-current/20">
                    <td className="p-2 font-mono">{row.key}</td>
                    <td className="p-2">{row.applicable === null ? "Not recorded" : row.applicable ? "Yes" : "No"}</td>
                    <td className="p-2">{row.decision ? DECISIONS[row.decision] ?? row.decision : "Not decided"}</td>
                    <td className="p-2">
                      {row.decided_at ? <>{row.decided_role === "deputy_io" ? "Deputy IO" : "IO"} <time className="text-sm" dateTime={row.decided_at}>{row.decided_at.slice(0, 10)}</time></> : "-"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>
      <section className="space-y-3 rounded-lg border border-current/20 p-5">
        <h2 className="text-xl font-semibold">Signatures</h2>
        <dl className="divide-y divide-current/20">
          {["Business owner: package", "Information Officer: pack v2"].map(title => (
            <div key={title} className="flex flex-wrap justify-between gap-x-3 py-2">
              <dt>{title}</dt>
              <dd>Not signed</dd>
            </div>
          ))}
        </dl>
        <p>Signing is off until the signing key is set.</p>
      </section>
      <RefuseForm releaseId={view.release.id} snapshotId={snapshot.id} onRefused={onRefused} />
    </>
  );
}

function RefuseForm({ releaseId, snapshotId, onRefused }: { releaseId: string; snapshotId: string; onRefused: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    let result: Awaited<ReturnType<typeof refuseScopedGate>>;
    try {
      result = await refuseScopedGate({ data: { releaseId, snapshotId, reason } });
    } catch {
      setBusy(false);
      return setError("The refusal was not saved. Try again.");
    }
    setBusy(false);
    if ("error" in result) return setError(result.error);
    onRefused();
    await router.invalidate();
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <h2 className="text-xl font-semibold">Refuse</h2>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <label className="block space-y-1">
        <span>Reason for refusal</span>
        <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} className="w-full rounded border border-current/20 p-2" />
      </label>
      <button type="submit" disabled={busy} className="cursor-pointer rounded border border-current/20 px-3 py-2">Refuse and return to Scoping</button>
    </form>
  );
}
