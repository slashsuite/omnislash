import { createFileRoute } from "@tanstack/react-router";
import { getSteering } from "../../server/jasper/steering.ts";
import { Steering } from "./steering.tsx";

export const Route = createFileRoute("/jasper/test/steering")({
  loader: () => getSteering({ data: "test" }),
  gcTime: 0,
  component: () => <Steering data={Route.useLoaderData()} />,
});
