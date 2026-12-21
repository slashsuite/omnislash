import type { Work } from "../../server/jasper/my-work.ts";
import { StatusPill } from "./StatusPill.tsx";

export function MyWork({ data }: { data: Work | null }) {
  if (!data) return <p>This page is not available to you.</p>;
  const cards = [
    ["Active releases I sponsor or own", data.owned],
    ["My open checks", data.open],
    ["Near gate", data.near],
  ] as const;
  return <>
    <dl className="grid gap-3 sm:grid-cols-3">
      {cards.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-current/20 bg-current/5 p-4">
          <dt>{label}</dt>
          <dd className="mt-2 text-3xl font-semibold">{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
    <p className="text-sm">Near gate counts releases I sponsor or own in Scoping with zero or one failed freeze check.</p>
    <h2 className="text-xl font-semibold">Checks waiting on me</h2>
    {data.open === null && <p role="alert">My work is incomplete. Some records could not be read. Affected totals are hidden.</p>}
    {data.open === 0 && <p>No open checks assigned to you.</p>}
    <ul className="space-y-3">
      {data.tasks.map(({ id, title, area, check, role, text }) => (
        <li key={id + check} className="grid gap-3 rounded-lg border border-current/20 p-4 sm:grid-cols-2 sm:items-center">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <StatusPill tone="todo">{area === "intake" ? "Intake" : "Scoping"}</StatusPill>
              {id} · {role}
            </div>
            <p className="font-semibold">{title}</p>
          </div>
          <a className="underline underline-offset-4" href={`/projects/releases/${id}/${area}`}>{text}</a>
        </li>
      ))}
    </ul>
  </>;
}
