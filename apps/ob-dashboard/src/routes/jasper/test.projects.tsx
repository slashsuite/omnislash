import { createFileRoute } from "@tanstack/react-router";
import { getProjectsHome } from "../../server/jasper/projects.ts";
import { Projects } from "./projects.tsx";

export const Route = createFileRoute("/jasper/test/projects")({
  loader: () => getProjectsHome({ data: "test" }),
  gcTime: 0,
  component: () => <Projects data={Route.useLoaderData()} />,
});
