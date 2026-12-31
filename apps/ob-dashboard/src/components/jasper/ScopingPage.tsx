import { ScopingEvidence, type EvidenceActions } from "./ScopingEvidence.tsx";
import { ScopingStaffRules, type SaveStaffRule } from "./ScopingStaffRules.tsx";
import { useEffect, useRef, useState } from "react";
import { ReadinessChecks, type Place } from "./ReadinessChecks.tsx";
import { Tabs } from "@slashsuite/ui-react";
import { type DeadlineView } from "./CheckDeadline.tsx";
import { ScopingOverlap, type SaveOverlap } from "./ScopingOverlap.tsx";
import { checkActions, type CheckContext } from "../../lib/check-actions.ts";
import type { SavePrivacy } from "./ProductPrivacy.tsx";
import { ScopingCost, type SaveCost } from "./ScopingCost.tsx";
import { ScopingConditions, type SaveConditions } from "./ScopingConditions.tsx";
import { ScopingPack, type SavePack } from "./ScopingPack.tsx";
import { ScopingPlans, type SavePlan } from "./ScopingPlans.tsx";
import { MeasureEditor, type MeasureActions } from "./MeasureEditor.tsx";
import type { Editor } from "./ScopingEditor.tsx";
import type { ReactNode } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

import { ScopingRegisters, registers, labels, type Register } from "./ScopingRegisters.tsx";

export const sections = ["checks", "measures", "overlap", "cost", "conditions", "evidence", "pack", "staff", "plans"] as const;
export type ReadinessSection = typeof sections[number];

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = "scoping-" + title.toLowerCase().replace(/[^a-z]+/g, "-");
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

type Freeze = (latest: number) => Promise<{ error: string | null }>;

function FreezePackage({ view, freeze }: { view: ScopingView; freeze: Freeze | undefined }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = view.freeze;
  const passing = view.checks.filter(c => c.pass).length;
  const reason = state?.frozen ? "This package is frozen."
    : !state?.canFreeze || !freeze ? "Only the assigned PM can freeze this package."
    : passing !== 13 || view.checks.length !== 13 ? passing + " of 13 checks pass."
    : state.missing.join(" ");
  const primary = "min-h-11 rounded bg-blue-700 px-4 py-2 font-medium text-white disabled:cursor-not-allowed disabled:bg-neutral-600";
  async function send() {
    if (busy || reason || !freeze || !state) return;
    setBusy(true);
    try {
      setError((await freeze(state.latest)).error);
    } catch {
      setError("Could not confirm the freeze. Reload Scoping before trying again.");
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }
  return <div className="space-y-2 pt-2 text-base">
    {error ? <div role="alert">
      <p>{error}</p>
      <button type="button" className="min-h-11 underline" onClick={() => window.location.reload()}>Reload Scoping</button>
    </div> : confirm && !reason ? <>
      <p>Freeze the package? Editing stops and the release moves to the Scoped gate.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={busy} onClick={send}>
          {busy ? "Freezing…" : "Freeze and send to gate"}
        </button>
        <button type="button" className="min-h-11 rounded border px-4 py-2" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
      </div>
    </> : <>
      <button type="button" className={primary} disabled={!!reason} aria-describedby={reason ? "freeze-reason" : undefined}
        onClick={() => setConfirm(true)}>Freeze the package</button>
      {reason && <p id="freeze-reason">{reason}</p>}
    </>}
  </div>;
}

export function ScopingPage({ freeze, evidenceActions, owner, register = "readiness", onRegister, section, onSection, checkContext, view, editor, measures, notice, savePlan, savePrivacy, saveCost, saveOverlap, saveConditions, savePack, saveStaffRule }: { freeze?: Freeze | undefined; evidenceActions?: EvidenceActions | undefined; saveStaffRule?: SaveStaffRule | undefined; savePack?: SavePack | undefined; section?: ReadinessSection | undefined; onSection?: (next: ReadinessSection) => void; owner?: string | undefined; register?: Register; onRegister?: (next: Register) => void; saveConditions?: SaveConditions | undefined; saveOverlap?: SaveOverlap | undefined; savePrivacy?: SavePrivacy | undefined; saveCost?: SaveCost | undefined; checkContext?: CheckContext | undefined; savePlan?: SavePlan | undefined; measures?: MeasureActions | undefined; view: (ScopingView & DeadlineView) | null; editor?: Editor | undefined; notice?: string | undefined }) {
  const page = useRef<HTMLDivElement>(null);
  const jumped = useRef(false);
  useEffect(() => {
    const row = page.current?.querySelector("nav");
    const chip = row?.querySelector<HTMLElement>("[aria-pressed=true]");
    // Only the row moves: scrollIntoView would also move the page on load.
    if (row && chip) row.scrollLeft = chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2;
    if (!jumped.current) return;
    jumped.current = false;
    // A check's link is hidden with its panel, so focus moves to the chip or tab it opened.
    (register === "readiness" ? page.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]") : chip)?.focus();
  }, [register, section]);
  function go(place: Place) {
    jumped.current = true;
    if ("register" in place) onRegister?.(place.register);
    else onSection?.(place.section);
  }
  if (!view) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">No release</h1>
      </div>
    );
  }
  const { header: h, checks } = view;
  const passing = checks.filter(c => c.pass).length;
  const actions = checkActions("scoping", checks, checkContext);
  const tabs: { value: ReadinessSection; label: string; count?: number; panel: ReactNode }[] = [
    {
      value: "checks",
      label: "Checks",
      panel: (
        <Section title="Freeze readiness" aside={<p className="text-sm">{actions.summary}</p>}>
          <ReadinessChecks rows={actions.rows} view={view} names={checkContext?.names} go={go} />
          <FreezePackage key={[h.initiative, h.release, view.freeze?.latest].join("/")} view={view} freeze={freeze} />
        </Section>
      ),
    },
  ];
  if (view.measure) tabs.push({
    value: "measures",
    label: "Team measures",
    panel: <Section title="Team measures">
        <MeasureEditor key={h.initiative + "/" + h.release + "/" + view.measure.revision} record={view.measure} actions={measures} active={h.stage===3 && h.state==="active"} />
      </Section>,
  });
  if (view.overlap) tabs.push({
    value: "overlap",
    label: "PM overlap",
    panel: <ScopingOverlap key={[h.initiative, h.release, view.overlap.expected, view.overlap.fingerprint].join("/")}
        review={view.overlap} save={saveOverlap} />,
  });
  if (view.cost) tabs.push({
    value: "cost",
    label: "Cost estimate",
    panel: <ScopingCost key={"cost/" + h.initiative + "/" + h.release} cost={view.cost} save={saveCost} />,
  });
  if (view.conditions) tabs.push({
    value: "conditions",
    label: "Rollout conditions",
    panel: <ScopingConditions key={"conditions/" + h.initiative + "/" + h.release} conditions={view.conditions} save={saveConditions} />,
  });
  if (view.evidence) tabs.push({
    value: "evidence", label: "Evidence owners",
    panel: <ScopingEvidence key={h.initiative + "/" + h.release} evidence={view.evidence} actions={evidenceActions} />,
  });
  if (view.pack) tabs.push({
    value: "pack",
    label: "Document pack",
    panel: <Section title="Document pack">
      <ScopingPack key={h.initiative + "/" + h.release} pack={view.pack} save={savePack} />
    </Section>,
  });
  if (view.staffRules) tabs.push({
    value: "staff",
    label: "Staff rules",
    panel: <Section title="Staff rules">
      <ScopingStaffRules key={h.initiative + "/" + h.release} header={h} rules={view.staffRules} save={saveStaffRule} />
    </Section>,
  });
  if (view.plans) tabs.push({
    value: "plans",
    label: "Plans",
    panel: <div className="space-y-6 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
        <ScopingPlans key={h.initiative + "/" + h.release} plans={view.plans} save={savePlan} />
      </div>,
  });
  const current = tabs.find(tab => tab.value === section)?.value ?? "checks";
  return (
    <div ref={page} className="space-y-6">
      {view.returned && <p className="break-words">Returned from the Scoped gate on <time dateTime={view.returned.date}>{view.returned.date.slice(0, 10)}</time>: {view.returned.reason}</p>}
      <nav aria-label="Scoping registers" className="relative flex gap-1 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:py-1 sm:flex-wrap">
        {registers.map(key => <button key={key} aria-pressed={key === register}
          className="shrink-0 rounded-full border border-current/20 px-1.5 py-2 text-base aria-pressed:bg-neutral-900 aria-pressed:text-white dark:aria-pressed:bg-neutral-100 dark:aria-pressed:text-neutral-900"
          onClick={() => onRegister?.(key)}>
          {key === "signoffs" ? "Sign-off" : labels[key]} {key === "readiness" ? passing + "/" + checks.length : key === "scope" ? view.scopeCounts.total : view[key === "acceptance" ? "criteria" : key].length}
        </button>)}
      </nav>
      {notice && <p>{notice}</p>}
      <div hidden={register !== "readiness"} className="space-y-4">
        <Tabs label="Readiness sections" value={current} onChange={next => onSection?.(next as ReadinessSection)} items={tabs} />
      </div>
      <div hidden={register === "readiness" && current !== "checks"} className="space-y-6">
        <ScopingRegisters savePrivacy={savePrivacy} owner={owner} key={h.initiative + "/" + h.release} register={register} view={view} editor={editor} />
      </div>
    </div>
  );
}
