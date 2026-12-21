import { createFileRoute } from "@tanstack/react-router";
import { Board, BoardColumn } from "@slashsuite/ui-react";
import { getProjectsHome, type ProjectsHome } from "../../server/jasper/projects.ts";

export const Route = createFileRoute("/projects/")({
  loader: () => getProjectsHome({ data: "live" }),
  gcTime: 0,
  component: () => <Projects base="/projects" data={Route.useLoaderData()} />,
});

function intakeHref(id: string) {
  const [initiative, release] = id.split("/");
  return `/projects/releases/${initiative}/${release}/intake`;
}

export function Projects({ data }: { base: string; data: ProjectsHome | null }) {
  if (!data) return <main className="mx-auto max-w-lg px-6 py-16 text-base">This page is not available to you.</main>;
  const { counts, stages } = data;
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-6 py-10 text-base">
      <h1 className="text-2xl font-semibold">Projects</h1>
      <p className="text-sm" data-counts>
        {counts.initiatives} initiatives · {counts.active} active releases · {counts.paused} paused · {counts.closed} closed
      </p>
      <Board label="Releases by stage">
        {stages.map((s) => (
          <div key={s.stage} className="flex flex-col gap-2">
            <BoardColumn title={`${s.stage}. ${s.name}`} count={s.count} empty="No releases">
              {s.cards.map((card) => (
                <a key={card.id} href={intakeHref(card.id)} className="block space-y-1 hover:underline">
                  <span className="block text-sm">{card.business} · {card.id}</span>
                  <span className="block">{card.title}</span>
                </a>
              ))}
            </BoardColumn>
            {s.showing && <p className="px-3 text-sm">{s.showing}</p>}
          </div>
        ))}
      </Board>
    </main>
  );
}
