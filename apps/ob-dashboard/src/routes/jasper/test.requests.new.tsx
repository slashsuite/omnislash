import { createFileRoute } from "@tanstack/react-router";
import { NewRequest } from "./requests.new.tsx";

export const Route = createFileRoute("/jasper/test/requests/new")({
  component: () => <NewRequest workspace="test" />,
});
