import { ProjectEmpty } from "../../components/jasper/ProjectEmpty.tsx";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { decideSteering, getSteering } from "../../server/jasper/steering.ts";

export const Route = createFileRoute("/projects/steering")({
  loader: () => getSteering({ data: "live" }),
  component: () => <Steering data={Route.useLoaderData()} />,
});

type Row = NonNullable<Awaited<ReturnType<typeof getSteering>>>["rows"][number];

function stateLabel(row: Row) {
  switch (row.subState) {
    case "steering_started": return "Started";
    case "steering_wait": return "Waiting until " + row.nextReviewOn;
    case "steering_dispute": return "With the CEO until " + row.deadline;
    default: return "On the agenda";
  }
}

function Decisions({ row }: { row: Row }) {
  const router = useRouter();
  const [review, setReview] = useState("");
  const [deadline, setDeadline] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(move: "start" | "wait" | "ceo") {
    setBusy(true);
    setMessage("");
    try {
      const result = await decideSteering({ data: {
        releaseId: row.id, expectedN: row.expectedN, move,
        ...(move === "wait" && { nextReviewOn: review }),
        ...(move === "ceo" && { nextDeadline: deadline }),
      } });
      if (result.ok) await router.invalidate();
      else setMessage(result.message);
    } catch {
      setMessage("Could not confirm the decision. Reload to check the release.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} aria-label={"Decision for " + row.id}
      className="grid grid-cols-[1fr_auto] items-end gap-2 [&_button]:cursor-pointer [&_button]:rounded-md [&_button]:border [&_button]:px-3 [&_button]:py-1 disabled:opacity-60 [&_input]:block [&_input]:rounded-md [&_input]:border [&_input]:border-current/30 [&_input]:p-1">
      <button className="col-span-2 bg-emerald-500/15" onClick={() => save("start")}>Start</button>
      <label>Next review<input type="date" value={review} onChange={e => setReview(e.target.value)} /></label>
      <button onClick={() => save("wait")}>Wait</button>
      <label>Deadline<input type="date" value={deadline} onChange={e => setDeadline(e.target.value)} /></label>
      <button onClick={() => save("ceo")}>CEO</button>
      {message && <p className="col-span-2 max-w-64" role="alert">{message}</p>}
    </fieldset>
  );
}

export function Steering({ data }: { data: Awaited<ReturnType<typeof getSteering>> }) {
  if (!data) return <p>Steering unavailable.</p>;
  return (
    <div className="mx-auto max-md:pt-0 w-full min-w-0 max-w-[1180px] space-y-3 px-4 py-6 text-base">
      <h1 className="text-3xl font-semibold">Steering</h1>
      {data.rows.length > 0 && <p className="text-sm">{data.showing}</p>}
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
                <td>{row.subState === "steering" && <Decisions row={row} />}</td>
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
