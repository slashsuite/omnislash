import { createFileRoute } from "@tanstack/react-router";
import { Jasper } from "./my-work.tsx";

export const Route = createFileRoute("/projects/test/my-work")({
  component: () => <Jasper base="/projects/test" />,
});
