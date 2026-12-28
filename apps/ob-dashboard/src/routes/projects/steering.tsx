import { ProjectEmpty } from "../../components/jasper/ProjectEmpty.tsx";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { validDate } from "../../../../../platform/state-machine/src/release-checks.ts";
import { useId, useState } from "react";
import { decideSteering, getSteering } from "../../server/jasper/steering.ts";

export const Route = createFileRoute("/projects/steering")({
  loader: () => getSteering({ data: "live" }),
  component: () => <Steering data={Route.useLoaderData()} />,
});

type Data = Awaited<ReturnType<typeof getSteering>>;
type Row = Exclude<Data, null | { kind: "failed" }>["rows"][number];

function stateLabel(row: Row) {
  switch (row.subState) {
    case "steering_started": return "Started";
    case "steering_wait": return "Waiting until " + row.nextReviewOn;
    case "steering_dispute": return "With the CEO until " + row.deadline;
    default: return "On the agenda";
  }
}

function DatedDecision({ move, min, save }: {
  move: "wait" | "ceo";
  min: string;
  save: (move: "wait" | "ceo", date: string) => void;
}) {
  const id = useId();
  const [date, setDate] = useState("");
  const [invalid, setInvalid] = useState(false);
  const wait = move === "wait";
  const reason = !date && !invalid ? (wait ? "Choose a review date first." : "Choose a deadline first.")
    : validDate(date) && date >= min && !invalid ? "" : "Choose a date after today.";
  return <>
    <label>{wait ? "Next review" : "Deadline"}
      <input type="date" min={min} value={date} onChange={e => setDate(e.target.value)}
        onInput={e => setInvalid(e.currentTarget.validity.badInput)} />
    </label>
    <button disabled={!!reason} aria-describedby={reason ? id : undefined}
      onClick={() => save(move, date)}>{wait ? "Wait" : "CEO"}</button>
    {reason && <p className="col-span-2" id={id}>{reason}</p>}
  </>;
}

function Decisions({ row, min }: { row: Row; min: string }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(move: "start" | "wait" | "ceo", date = "") {
    setBusy(true);
    setMessage("");
    try {
      const result = await decideSteering({ data: {
        releaseId: row.id, expectedN: row.expectedN, move,
        ...(move === "wait" && { nextReviewOn: date }),
        ...(move === "ceo" && { nextDeadline: date }),
      } });
      if (result.ok) await router.invalidate();
      else setMessage(result.message);
    } catch {
      setMessage("Could not confirm the decision. Reload to check the release.");
    } finally {
      setBusy(false);
    }
  }
  const { start, wait, ceo } = row.can;
  if (!start && !wait && !ceo) return <>Only the steering recorder can record this decision.</>;
  return (
    <fieldset disabled={busy} aria-label={"Decision for " + row.id}
      className="grid grid-cols-[1fr_auto] items-end gap-2 [&_button]:min-h-11 [&_button]:cursor-pointer [&_button]:rounded-md [&_button]:border [&_button]:px-3 [&_button]:py-1 [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-60 [&_input]:block [&_input]:min-h-11 [&_input]:rounded-md [&_input]:border [&_input]:border-current/30 [&_input]:p-1">
      {start && <button className="col-span-2 bg-emerald-500/15" onClick={() => save("start")}>Start</button>}
      {wait && <DatedDecision move="wait" min={min} save={save} />}
      {ceo && <DatedDecision move="ceo" min={min} save={save} />}
      {busy && <p className="col-span-2" role="status">Saving…</p>}
      {message && <p className="col-span-2 max-w-64" role="alert">{message}</p>}
    </fieldset>
  );
}

export function Steering({ data }: { data: Data }) {
  if (!data) return <p className="text-base">This page is not available to you.</p>;
  if ("kind" in data) return <p className="text-base">Steering could not be loaded. Reload the page. If it fails again, ask an administrator.</p>;
  const tomorrow = new Date(data.today);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const min = tomorrow.toISOString().slice(0, 10);
  return (
    <div className="w-full min-w-0 max-w-[70rem] space-y-3 text-base">
      <h1 className="text-3xl font-semibold">Steering</h1>
      {data.rows.length > 0 && <p>{data.showing}</p>}
      {data.rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-current/20">
          <table className="w-full text-left [&_td]:p-3 [&_th]:p-3">
            <caption className="p-3 text-left text-sm">Order: date entered Steering</caption>
            <thead className="bg-current/5">
              <tr>{["Release", "Title", "Business", "Needs", "POPIA", "Value a month", "Cost", "State", "Decision"]
                .map(label => <th key={label} scope="col">{label}</th>)}</tr>
            </thead>
            <tbody>{data.rows.map(row => (
              <tr key={row.id} className="border-t border-current/15 align-top">
                <th scope="row" className="whitespace-nowrap">{row.id}</th>
                <td>{row.title}</td><td>{row.business}</td><td>{row.needs}</td><td>{row.popia}</td>
                <td>{row.valueAMonth ?? "Not recorded"}</td><td>{row.cost ?? "Not recorded"}</td>
                <td>{stateLabel(row)}</td>
                <td>{row.subState === "steering" ? <Decisions row={row} min={min} />
                  : row.subState === "steering_started" ? "Decision recorded."
                  : "Decision recorded. No page can record the next decision yet."}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {!data.rows.length && <ProjectEmpty title="No releases are at Steering."
        link={{ href: data.workspace === "test" ? "/projects/test" : "/projects", label: "Back to Projects" }}>
        <p>At stage 5, Steering decides whether to start work, wait for another review or refer the decision to the CEO.</p>
        {!!data.preview?.links.length && <>
          <h3 className="font-semibold">Near the Scoped gate</h3>
          <ul className="space-y-3">{data.preview.links.map(row => <li key={row.id}>
            <a className="underline" href={"/projects/releases/" + row.id}>{row.id} · {row.title}</a>
          </li>)}</ul>
        </>}
        {data.preview?.unavailable && <p>Some previews are unavailable.</p>}
      </ProjectEmpty>}
    </div>
  );
}
