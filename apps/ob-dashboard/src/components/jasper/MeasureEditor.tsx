import { useId, useState } from "react";
import type { MeasureChange } from "../../../../cli/src/measure-definition.ts";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

export type MeasureActions = { pm: boolean; owner: boolean; save: (change: MeasureChange) => Promise<void> };
type RecordView = NonNullable<ScopingView["measure"]>;
const fields = {
  register: "Register",
  countRule: "Count rule",
  sample: "Team sample",
  savingsFormula: "Savings formula",
  exclusions: "Exclusions",
  qualityLimits: "Quality limits",
};
const days = ["day30", "day90"] as const;
const outcomes = ["success", "failure"] as const;
const button = "min-h-11 rounded border border-current/20 px-3 py-2 font-medium disabled:opacity-50";
const control = "block w-full min-w-0 rounded border border-current/20 p-2 bg-transparent";
const incompleteReason = "Complete every measure and limit before you sign.";
export function MeasureEditor({
  record: r,
  actions,
  active,
}: {
  record: RecordView;
  actions: MeasureActions | undefined;
  active: boolean;
}) {
  const d = r.definition;
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  const missing = keys.filter(k => !d?.[k]).map(k => fields[k]);
  const [editing, setEditing] = useState<"define" | "limits" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState<number[]>([]);
  const signatureId = useId();
  const explainSignature = !r.complete && !busy;
  const can = active && !r.frozen && !r.hold && actions;
  const pm = can && actions.pm,
    owner = can && actions.owner;
  const measures = d?.measures ?? [];
  function cancel() {
    setEditing(null);
    setError("");
  }
  async function submit(change: MeasureChange) {
    if (!actions || busy) return;
    setBusy(true);
    setError("");
    try {
      await actions.save(change);
      cancel();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Try again.");
    } finally {
      setBusy(false);
    }
  }
  function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const text = (key: string) => String(data.get(key) ?? "");
    const lines = (key: string) =>
      text(key)
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean);
    if (editing === "define") {
      void submit({
        action: "define",
        definition: {
          register: text("register"),
          countRule: text("countRule"),
          sample: text("sample"),
          savingsFormula: text("savingsFormula"),
          exclusions: lines("exclusions"),
          qualityLimits: lines("qualityLimits"),
          measures: rows.map((i) => ({ key: text("key" + i), unit: text("unit" + i) })),
        },
      });
    } else {
      void submit({
        action: "limits",
        limits: measures.map(({ key }, i) => {
          function at(day: string) {
            const limits: NonNullable<(typeof measures)[number]["day30"]> = {};
            for (const outcome of outcomes) {
              const field = i + day + outcome;
              if (text(field) !== "")
                limits[outcome] = { op: text(field + "op") as "<" | "<=" | ">" | ">=", value: Number(text(field)) };
            }
            return limits;
          }
          return { key, day30: at("day30"), day90: at("day90") };
        }),
      });
    }
  }
  if (r.frozen) return <p>Frozen package. Measure evidence is unavailable here.</p>;
  function nextAction() {
    if (!r.gaps.length) return "Both signatures recorded";
    if (r.complete) {
      if (!r.pm && !r.owner) return "The PM and business owner can sign in either order";
      return r.pm ? "The business owner needs to sign" : "The PM needs to sign";
    }
    return r.gaps[0]?.includes("needs a numeric limit")
      ? "The business owner needs to complete the limits"
      : "The PM needs to complete the definition";
  }
  return (
    <div className="space-y-4 break-words">
      {r.revision ? <>
        <p className="font-semibold">Version {r.revision}{!r.hold && ` · ${nextAction()}`}</p>
        <p>
          PM · {r.pm ? r.pm.name + " · " + r.pm.at : "Unsigned"}
          <br />
          Business owner · {r.owner ? r.owner.name + " · " + r.owner.at : "Unsigned"}
        </p>
      </> : <>
        <p className="font-semibold">No measure definition yet</p>
        <p>The PM records what to count, the team sample and how to work out savings. The business owner then sets the limits, and both sign.</p>
      </>}
      {r.hold && <p>Text on this release is held for review. No page can release this hold yet. Ask an administrator.</p>}
      {!pm && !owner && <p>Read only</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (editing) save(e.currentTarget);
        }}
      >
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {keys.map((k) => {
            const value = d?.[k],
              multiple = k === "exclusions" || k === "qualityLimits";
            return editing === "define" ? (
              <label className="block" key={k}>
                {fields[k]}
                {multiple ? " (one per line, leave blank for none)" : ""}
                <textarea
                  className={control}
                  rows={2}
                  name={k}
                  defaultValue={Array.isArray(value) ? value.join("\n") : (value ?? "")}
                />
              </label>
            ) : !value ? null : (
              <p key={k}>
                <strong>{fields[k]}</strong> · {Array.isArray(value) ? value.join(", ") || "None" : value}
              </p>
            );
          })}
          {r.revision > 0 && editing !== "define" && missing.length > 0 && <p>Not set: {missing.join(", ")}</p>}
          {editing === "define" ? (
            <>
              <p>Changing a key or unit clears its limits. Saving changes clears both signatures.</p>
              {rows.map((i, n) => (
                <div key={i} className="grid gap-2 sm:grid-cols-3 sm:items-end">
                  <label>
                    Measure key {n + 1}
                    <input className={control} name={"key" + i} defaultValue={measures[i]?.key} />
                  </label>
                  <label>
                    Unit {n + 1}
                    <input className={control} name={"unit" + i} defaultValue={measures[i]?.unit} />
                  </label>
                  <button type="button" className={button} onClick={() => setRows(rows.filter((x) => x !== i))}>
                    Remove measure {n + 1}
                  </button>
                </div>
              ))}
              <button
                className={button}
                type="button"
                onClick={() => setRows([...rows, Math.max(measures.length, ...rows) + 1])}
              >
                Add measure
              </button>
            </>
          ) : (
            measures.map((m, i) => (
              <fieldset key={m.key} className="min-w-0 space-y-2 rounded border border-current/20 p-3">
                <legend>
                  {m.key} · {m.unit || "Unit missing"}
                </legend>
                {days.map((day) =>
                  outcomes.map((outcome) => {
                    const l = m[day]?.[outcome],
                      name = i + day + outcome,
                      label = "Day " + day.slice(3) + " " + outcome;
                    return editing === "limits" ? (
                      <div key={name} className="grid grid-cols-[1fr_5rem_1fr] items-center gap-2">
                        <label htmlFor={name}>{label}</label>
                        <select
                          name={name + "op"}
                          aria-label={label + " comparison"}
                          className={control}
                          defaultValue={l?.op}
                        >
                          {["<", "<=", ">", ">="].map((op) => (
                            <option key={op}>{op}</option>
                          ))}
                        </select>
                        <input
                          id={name}
                          className={control}
                          name={name}
                          type="number"
                          step="any"
                          defaultValue={l?.value}
                        />
                      </div>
                    ) : (
                      <p key={name}>
                        {label} · {l ? l.op + " " + l.value : "Not set"}
                      </p>
                    );
                  }),
                )}
              </fieldset>
            ))
          )}
          <div className="flex flex-wrap items-start gap-2">
            {editing ? (
              <>
                <button className={button} type="submit">
                  {editing === "define" ? "Save definition" : "Save limits"}
                </button>
                <button className={button} type="button" onClick={cancel}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                {pm && (
                  <button
                    className={button}
                    type="button"
                    onClick={() => {
                      setRows(Array.from({ length: measures.length || 1 }, (_, i) => i));
                      setEditing("define");
                    }}
                  >
                    {r.revision ? "Edit" : "Add"} definition
                  </button>
                )}
                {owner && measures.length > 0 && (
                  <button className={button} type="button" onClick={() => setEditing("limits")}>
                    Edit limits
                  </button>
                )}
                {r.revision > 0 && pm && !r.pm && (
                  <div className="space-y-1">
                    <button
                      type="button"
                      className={button}
                      disabled={!r.complete}
                      aria-describedby={explainSignature ? signatureId + "-pm" : undefined}
                      onClick={() => void submit({ action: "sign_pm" })}
                    >
                      Sign as PM
                    </button>
                    {explainSignature && <p id={signatureId + "-pm"}>{incompleteReason}</p>}
                  </div>
                )}
                {r.revision > 0 && owner && !r.owner && (
                  <div className="space-y-1">
                    <button
                      type="button"
                      className={button}
                      disabled={!r.complete}
                      aria-describedby={explainSignature ? signatureId + "-owner" : undefined}
                      onClick={() => void submit({ action: "sign_owner" })}
                    >
                      Sign as business owner
                    </button>
                    {explainSignature && <p id={signatureId + "-owner"}>{incompleteReason}</p>}
                  </div>
                )}
              </>
            )}
          </div>
        </fieldset>
      </form>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
