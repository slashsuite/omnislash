import { StatusPill } from "../../components/jasper/StatusPill.tsx";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { getScopedGate, refuseScopedGate } from "../../server/jasper/gate.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release/gate")({
  loader: ({ params }) => getScopedGate({ data: { initiative: params.initiative, release: params.release } }),
  gcTime: 0,
  component: ScopedGate,
});

type View = Exclude<Awaited<ReturnType<typeof getScopedGate>>, null | { error: string }>;

const GROUP_TITLES: Record<string, string> = {
  scope: "Scope", requirement: "Requirements", criterion: "Acceptance criteria", question: "Questions", risk: "Risks",
};
const DECISIONS: Record<string, string> = { cleared: "Cleared", not_applicable: "Not applicable", adverse: "Adverse" };

function ScopedGate() {
  const view = Route.useLoaderData();
  const [returned, setReturned] = useState(false);
  const shell = "mx-auto max-w-3xl space-y-8 px-4 py-10 sm:px-6";
  if (!view) return <main className={shell}>This page is not available to you.</main>;
  if ("error" in view) return <main className={shell}>{view.error}</main>;
  const { release, snapshot } = view;
  return (
    <main className={shell}>
      <header className="space-y-2">
        <p>{release.id}</p>
        <h1 className="text-2xl font-semibold">Stage 4 of 7: Scoped gate</h1>
        {snapshot && (
          <p>
            Snapshot S-{snapshot.n}, frozen by {snapshot.frozen_by}{" "}
            <time className="text-sm" dateTime={snapshot.frozen_at}>{snapshot.frozen_at.slice(0, 10)}</time>
          </p>
        )}
      </header>
      {returned && <p role="status" className="font-semibold">Returned to Scoping.</p>}
      {!view.atGate ? (
        <p>
          This release is not at the Scoped gate. It is at stage {release.stage}: {release.stage_name}.
        </p>
      ) : !snapshot ? (
        <p>No frozen snapshot yet.</p>
      ) : (
        <GateBody view={view} snapshot={snapshot} onRefused={() => setReturned(true)} />
      )}
    </main>
  );
}

function GateBody({ view, snapshot, onRefused }: {
  view: View; snapshot: NonNullable<View["snapshot"]>; onRefused: () => void;
}) {
  return (
    <>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Checks</h2>
        <ul className="divide-y rounded border">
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
              {check.gaps.length > 0 && (
                <ul className="list-disc pl-6">{check.gaps.map(gap => <li key={gap}>{gap}</li>)}</ul>
              )}
              {check.note && <p>{check.note}</p>}
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">Frozen items</h2>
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
      </section>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">POPIA checked summary</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr><th className="p-2">Check</th><th className="p-2">Applies</th><th className="p-2">Decision</th><th className="p-2">Decided</th></tr>
            </thead>
            <tbody>
              {view.popia.map(row => (
                <tr key={row.key} className="border-t">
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
      </section>
      <section className="grid gap-4 sm:grid-cols-2">
        {["Business owner: package", "Information Officer: pack v2"].map(title => (
          <div key={title} className="space-y-2 rounded border p-4">
            <h2 className="font-semibold">{title}</h2>
            <p>Not signed</p>
            <p>Signing is off until the signing key is set.</p>
            <button type="button" disabled className="rounded border px-3 py-2 opacity-50">Sign S-{snapshot.n}</button>
          </div>
        ))}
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
        <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} className="w-full rounded border p-2" />
      </label>
      <button type="submit" disabled={busy} className="cursor-pointer rounded border px-3 py-2">Refuse and return to Scoping</button>
    </form>
  );
}
