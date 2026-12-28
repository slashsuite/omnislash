import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { signScopedGate, type getScopedGate } from "../../server/jasper/gate.ts";

type View = Extract<Awaited<ReturnType<typeof getScopedGate>>, { kind: "gate" }>;
const parts = [
  ["plan_signed", "Business owner: package", "Sign package"],
  ["sign_pack_v2", "Information Officer: pack v2", "Sign pack v2"],
] as const;
type Decision = typeof parts[number][0];
const button = "min-h-11 rounded border border-current/30 px-4 py-2 disabled:opacity-60";

export function GateSignatures({ view }: { view: View }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<{ decision: Decision; soloConfirmation: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { snapshot, signing } = view;
  if (!snapshot || !signing) return null;

  async function submit(decision: Decision) {
    if (!snapshot || !signing?.[decision].canSign || busy || confirm?.decision !== decision) return;
    setBusy(true);
    try {
      const result = await signScopedGate({ data: { releaseId: view.release.id, workspace: view.workspace,
        snapshotId: snapshot.id, expectedVersion: signing.version, decision, soloConfirmation: confirm.soloConfirmation } });
      if (result.error) setError(result.error);
      else await router.invalidate();
    } catch {
      setError("Could not confirm the signature. Reload the gate before trying again.");
    } finally {
      setConfirm(null);
      setBusy(false);
    }
  }
  return <section className="space-y-3 text-base">
    <h2 className="text-xl font-semibold">Signatures</h2>
    {signing.error && <p>{signing.error}</p>}
    {signing.solo && <p>Solo sign-off</p>}
    <div className="grid gap-4 md:grid-cols-2">
      {parts.map(([decision, title, label]) => {
        const part = signing[decision];
        return <article key={decision} className="min-w-0 space-y-3 rounded-lg border border-current/20 p-4 break-words">
          <h3 className="font-semibold">{title}</h3>
          {part.state === "signed" && part.date
            ? <p>Signed by {part.name} on <time dateTime={part.date}>{part.date.slice(0, 10)}</time></p>
            : <p>{part.state === "none" ? "Not signed" : "Cannot verify"}</p>}
          {view.atGate && signing.key === "ready" && part.role && part.state === "none" && <>
            {part.solo && <p>Solo sign-off</p>}
            {confirm?.decision === decision && part.canSign ? <>
              <p>Sign snapshot S-{snapshot.n}? You cannot undo a signature.</p>
              <div className="flex flex-wrap gap-2">
                <button className={button} disabled={busy} onClick={() => submit(decision)}>{busy ? "Signing…" : "Sign"}</button>
                <button className={button} disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
              </div>
            </> : <>
              <button className={button} disabled={!part.canSign || !!confirm || !!error}
                aria-describedby={part.disabledReason ? decision : undefined} onClick={() => setConfirm({ decision, soloConfirmation: part.soloConfirmation })}>{label}</button>
              {part.disabledReason && <p className="text-sm" id={decision}>{part.disabledReason}</p>}
            </>}
          </>}
        </article>;
      })}
    </div>
    {error && <div role="alert"><p>{error}</p><button className={button} onClick={() => window.location.reload()}>Reload gate</button></div>}
  </section>;
}
