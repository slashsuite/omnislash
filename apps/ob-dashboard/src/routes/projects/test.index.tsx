import { createFileRoute } from "@tanstack/react-router";
import { getProjectsHome } from "../../server/jasper/projects.ts";
import { Projects } from "./index.tsx";

export const Route = createFileRoute("/projects/test/")({
  loader: () => getProjectsHome({ data: "test" }),
  gcTime: 0,
  component: () => <Projects base="/projects/test" data={Route.useLoaderData()} />,
});
