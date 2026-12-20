import { createFileRoute } from "@tanstack/react-router";
import { Jasper } from "./index.tsx";

export const Route = createFileRoute("/jasper/test/")({
  component: () => <Jasper base="/jasper/test" />,
});
