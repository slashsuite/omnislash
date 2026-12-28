import { createFileRoute } from "@tanstack/react-router";
import { Jasper, load } from "./my-work.tsx";

export const Route = createFileRoute("/projects/test/my-work")({
  loader: () => load("test"),
  gcTime: 0,
  component: () => <Jasper {...Route.useLoaderData()} base="/projects/test" />,
});
