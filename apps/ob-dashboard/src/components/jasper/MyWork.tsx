import type { Work } from "../../server/jasper/my-work.ts";
import { ProjectEmpty } from "./ProjectEmpty.tsx";
import { StatusPill } from "./StatusPill.tsx";
import type { ProjectsHome } from "../../server/jasper/projects.ts";
import { ReleaseTable } from "./ProjectsList.tsx";

export function idle(data: Work) {
  return data.owned === 0 && data.open === 0;
}

export function MyWork({ base, data, home }: { base: string; data: Work | null; home?: ProjectsHome | null }) {
  if (!data) return <p>This page is not available to you.</p>;
  if (idle(data)) return <>
    <ProjectEmpty title="No open checks assigned to you." link={{ href: base + "/requests/new", label: "New request" }}>
      <p>An Intake or Scoping check shows here when it waits on a role that you hold.</p>
    </ProjectEmpty>
    {!!home?.list.length && <>
      <h2 className="pt-3 text-xl font-semibold">Active projects</h2>
      <ReleaseTable base={base} data={home} />
    </>}
    <p>
      <a className="underline underline-offset-4" href={base}>Open Projects</a>
      {home && home.list.length > 10 && ` to see all ${home.list.length}.`}
    </p>
  </>;
  const releases = new Map<string, typeof data.tasks>();
  for (const task of data.tasks) {
    const tasks = releases.get(task.id);
    if (tasks) tasks.push(task);
    else releases.set(task.id, [task]);
  }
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
      {Array.from(releases, ([id, tasks]) => (
        <li key={id} className="rounded-lg border border-current/20 p-4 [overflow-wrap:anywhere]">
          <h3 className="font-semibold">{tasks[0]!.title}</h3>
          <p className="mb-2 text-sm">{id} · {tasks.length} {tasks.length === 1 ? "check" : "checks"}</p>
          {tasks.map(({ area, check, role, text }) => (
            <div key={area + check} className="flex flex-wrap items-center gap-3 border-t border-current/20 py-3">
              <StatusPill tone="todo">{area === "intake" ? "Intake" : "Scoping"}</StatusPill>
              {role}
              <a className="underline underline-offset-4" href={`/projects/releases/${id}/${area}`}>{text}</a>
            </div>
          ))}
        </li>
      ))}
    </ul>
  </>;
}
