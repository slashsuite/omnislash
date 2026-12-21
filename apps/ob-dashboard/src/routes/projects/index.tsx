import { createFileRoute } from "@tanstack/react-router";
import { ProjectsList } from "../../components/jasper/ProjectsList.tsx";
import { getProjectsHome, type ProjectsHome } from "../../server/jasper/projects.ts";

export const Route = createFileRoute("/projects/")({
  loader: () => getProjectsHome({ data: "live" }),
  gcTime: 0,
  component: () => <Projects base="/projects" data={Route.useLoaderData()} />,
});

export function Projects({ base, data }: { base: string; data: ProjectsHome | null }) {
  if (!data) return <main className="mx-auto max-w-lg px-6 py-16 text-base">This page is not available to you.</main>;
  return <ProjectsList key={base} base={base} data={data} />;
}
