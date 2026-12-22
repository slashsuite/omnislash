import { processNext } from "../../lib/process-next.ts";
import { Button } from "@slashsuite/ui-react";
import { CheckGaps } from "./CheckActions.tsx";
import { ProcessGates } from "./ProcessGates.tsx";
import { Baseline } from "./Baseline.tsx";
import type { BaselineAction } from "../../../../cli/src/baseline.ts";
import { useState } from "react";
import type { Evidence } from "../../../../cli/src/current-process.ts";
import type { getCurrentProcess } from "../../server/jasper/current-process.ts";

type View = Extract<Awaited<ReturnType<typeof getCurrentProcess>>, { kind: "ok" }>;
const panel = "space-y-4 rounded-lg border border-current/20 p-5";
const link = "underline underline-offset-4";
const empty: Evidence = { steps: [], exceptions: [], noExceptions: false, handoffs: [], noHandoffs: false, fields: [] };
const groups = [
  { key: "steps", title: "Process walk", noun: "step", blank: { path: "Main", step: "", lane: "" } },
  { key: "exceptions", title: "Exceptions", noun: "exception", blank: { exception: "" }, none: "noExceptions" },
  { key: "handoffs", title: "Handoffs", noun: "handoff", blank: { today: "", destination: "" }, none: "noHandoffs" },
  {
    key: "fields",
    title: "Data map",
    noun: "field",
    blank: { name: "", location: "", source: "", sensitive: false, handling: "" },
  },
] as const;
const labels: Record<string, string> = {
  path: "Path",
  step: "Step",
  phase: "Phase that starts at step",
  lane: "Who does it",
  exception: "Exception",
  today: "Handoff today",
  destination: "New home",
  role: "Role",
  flowStep: "Flow step",
  name: "Field name",
  location: "Current location",
  source: "True source",
  sensitive: "Sensitive",
  handling: "Planned handling",
};

export function ProcessEditor({
  initial,
  save,
}: {
  initial: Evidence | null;
  save?: ((e: Evidence) => Promise<string>) | undefined;
}) {
  const [draft, setDraft] = useState(initial ?? empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const evidence = save ? draft : (initial ?? empty);
  return (
    <div className="space-y-5">
      {groups.map((group) => {
        const rows = evidence[group.key];
        const none = "none" in group ? group.none : null;
        return (
          <section key={group.key} className={panel}>
            <h2 className="text-xl font-semibold">{group.title}</h2>
            {save && group.key === "steps" && (
              <p>Phases are optional. Name a phase only at its first step. It runs until the next named phase.</p>
            )}
            {none &&
              (save ? (
                <label className="block">
                  <input
                    type="checkbox"
                    disabled={busy || !!rows.length}
                    checked={draft[none]}
                    onChange={(event) => setDraft({ ...draft, [none]: event.target.checked })}
                  />{" "}
                  No {group.key}
                </label>
              ) : (
                evidence[none] && <p>No {group.key}</p>
              ))}
            {!save && !rows.length && !(none && evidence[none]) && <p>Not recorded</p>}
            {rows.map((row, index) => (
              <div key={index} className="space-y-3 rounded-lg bg-current/5 p-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {Object.entries(
                    save && group.key === "steps" ? { phase: "", ...row } :
                    save && group.key === "fields" ? { role: "", flowStep: "", ...row } : row
                  ).map(([key, value]) => {
                    const label = labels[key] + " " + (index + 1);
                    function update(next: string | boolean) {
                      setDraft({
                        ...draft,
                        [group.key]: rows.map((r, i) => (i === index ? { ...r, [key]: next } : r)),
                      });
                    }
                    if (!save)
                      return (
                        <div key={key}>
                          <small className="block text-sm">{label}</small>
                          {typeof value === "boolean" ? (value ? "Yes" : "No") : value || "Missing"}
                        </div>
                      );
                    return (
                      <label key={key}>
                        {label}
                        {typeof value === "boolean" ? (
                          <input
                            className="ml-2"
                            disabled={busy}
                            type="checkbox"
                            checked={value}
                            onChange={(event) => update(event.target.checked)}
                          />
                        ) : (
                          <input
                            className="mt-1 block w-full rounded border border-current/20 bg-current/5 p-2"
                            disabled={busy}
                            maxLength={300}
                            value={value}
                            onChange={(event) => update(event.target.value)}
                          />
                        )}
                      </label>
                    );
                  })}
                </div>
                {save && (
                  <div className="flex flex-wrap gap-4">
                    {group.key === "steps" && index > 0 && (
                      <button
                        className={link}
                        disabled={busy}
                        onClick={() => {
                          const steps = [...draft.steps];
                          steps.splice(index - 1, 0, ...steps.splice(index, 1));
                          // The step moves. The phase starts keep their place.
                          setDraft({ ...draft, steps: steps.map((step, i) => ({ ...step, phase: draft.steps[i]?.phase ?? "" })) });
                        }}
                      >
                        Move step {index + 1} up
                      </button>
                    )}
                    <button
                      disabled={busy}
                      className={link}
                      onClick={() => {
                        const left: object[] = rows.filter((_, i) => i !== index);
                        const phase = group.key === "steps" && draft.steps[index]?.phase;
                        // A phase that loses its first step starts at the next one.
                        if (phase && draft.steps[index + 1] && !draft.steps[index + 1]?.phase?.trim())
                          left[index] = { ...left[index], phase };
                        setDraft({ ...draft, [group.key]: left });
                      }}
                    >
                      Remove {group.noun} {index + 1}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {save && !(none && draft[none]) && (
              <button
                className={link}
                disabled={busy}
                onClick={() => setDraft({ ...draft, [group.key]: [...rows, group.blank] })}
              >
                Add {group.noun}
              </button>
            )}
          </section>
        );
      })}
      {message && <p role="alert">{message}</p>}
      {save && (
        <Button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const error = await save(draft);
            if (error) setDraft(initial ?? empty);
            setMessage(error);
            setBusy(false);
          }}
        >
          Save evidence
        </Button>
      )}
    </div>
  );
}

export function CurrentProcessPage({
  view,
  params,
  submit,
  saveBaseline,
}: {
  view: View;
  saveBaseline: (action: BaselineAction) => Promise<string>;
  params: { initiative: string; release: string };
  submit: (input: { action: "save"; evidence: Evidence } | { action: "process" | "data" }) => Promise<string>;
}) {
  const { record, canEdit, canProcess, canData, hold, stage, state } = view;
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fieldCount = record.evidence?.fields.length ?? 0;
  const next = !hold && (stage !== 2 || state !== "active") ? "Review only" : processNext(record, view.baseline);
  return (
    <div className="space-y-5">
      <p>
        {view.title} · Revision {record.revision}
      </p>
      <div className={panel}>
        <strong>Next · {next}</strong>
        {!editing && fieldCount > 0 && (
          <p>
            <a className={link} href="#data-map" onClick={() => {
              const map = document.getElementById("data-map");
              const fold = map?.querySelector("details");
              if (fold) fold.open = true;
              map?.focus({ preventScroll: true });
            }}>
              Data map, {fieldCount} {fieldCount === 1 ? "field" : "fields"}
            </a>
          </p>
        )}
        <CheckGaps list gaps={record.corrections} />
        {next !== "Review only" && !canEdit && !canProcess && !canData && !view.canAgree && !view.canApprove && <p>Read only</p>}
        {canEdit && (
          <>
            <p>
              Record names and places only. Leave out values, samples and personal details. Rejected or held edits are
              cleared.
            </p>
            <button className={link} onClick={() => setEditing(!editing)}>
              {editing ? "Cancel edits" : "Edit evidence"}
            </button>
          </>
        )}
      </div>
      {canEdit && editing ? (
        <ProcessEditor
          initial={record.evidence}
          save={async (evidence) => {
            const message = await submit({ action: "save", evidence });
            if (!message) setEditing(false);
            return message;
          }}
        />
      ) : (
        <ProcessGates evidence={record.evidence} drafter={view.drafter} />
      )}
      <section className={panel}>
        <h2 className="text-xl font-semibold">Owner validation</h2>
        <p>
          Both owners confirm the walk, exceptions, handoffs, field names and true sources. The data owner also confirms
          roles, flow steps, locations, sensitivity and handling.
        </p>
        {(["process", "data"] as const).map((owner) => {
          const signature = record[owner];
          const label = owner === "process" ? "Process owner" : "Data owner";
          return (
            <div key={owner} className="flex flex-wrap items-center justify-between gap-3">
              <span>
                {label} ·{" "}
                {signature
                  ? `Validated by ${signature.signer} at ${signature.signed_at} on revision ${signature.revision}`
                  : "Awaiting validation"}
              </span>
              {!editing && !signature && !record.corrections.length && (owner === "process" ? canProcess : canData) && (
                <Button
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(await submit({ action: owner }));
                    setBusy(false);
                  }}
                >
                  {owner === "process" ? "Validate process" : "Validate data map"}
                </Button>
              )}
            </div>
          );
        })}
        {error && <p role="alert">{error}</p>}
      </section>
      {!editing && (
        <Baseline
          key={JSON.stringify(view.baseline.version)}
          baseline={view.baseline}
          canEdit={canEdit && !view.baseline.hold}
          canAgree={view.canAgree}
          canApprove={view.canApprove}
          save={saveBaseline}
        />
      )}
      {stage >= 3 && (
        <a className={link} href={`/projects/releases/${params.initiative}/${params.release}/scoping`}>
          Continue to Scoping →
        </a>
      )}
    </div>
  );
}
