import { getProjectsHome } from "../../server/jasper/projects.ts";
import { createFileRoute } from "@tanstack/react-router";
import { MyWork, idle } from "../../components/jasper/MyWork.tsx";
import { getMyWork } from "../../server/jasper/my-work.ts";

export const Route = createFileRoute("/projects/my-work")({
  loader: () => load("live"),
  gcTime: 0,
  component: () => <Jasper {...Route.useLoaderData()} base="/projects" />,
});

export async function load(workspace: "live" | "test") {
  const data = await getMyWork({ data: workspace });
  return { data, home: data && idle(data) ? await getProjectsHome({ data: workspace }) : null };
}

export function Jasper({ base, data, home }: { base: string } & Awaited<ReturnType<typeof load>>) {
  return (
    <div className="mx-auto max-md:pt-0 w-full max-w-[1180px] space-y-3 p-4 text-base [overflow-wrap:anywhere]">
      <h1 className="text-3xl font-semibold">My work</h1>
      <MyWork base={base} data={data} home={home} />
    </div>
  );
}
