import { getMyWork } from "../../server/jasper/my-work.ts";
import { createFileRoute } from "@tanstack/react-router";
import { Jasper } from "./my-work.tsx";

export const Route = createFileRoute("/projects/test/my-work")({
  loader: () => getMyWork({ data: "test" }),
  gcTime: 0,
  component: () => <Jasper base="/projects/test" data={Route.useLoaderData()} />,
});
