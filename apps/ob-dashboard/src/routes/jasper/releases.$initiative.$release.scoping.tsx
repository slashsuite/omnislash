import { createFileRoute } from "@tanstack/react-router";
import { ScopingPage } from "../../components/jasper/ScopingPage.tsx";
import { getScoping } from "../../server/jasper/scoping.ts";

export const Route = createFileRoute("/jasper/releases/$initiative/$release/scoping")({
  loader: ({ params }) => getScoping({ data: { initiative: params.initiative, release: params.release } }),
  component: Scoping,
});

function Scoping() {
  const result = Route.useLoaderData();
  return <ScopingPage view={result.signedIn ? result.view : null} />;
}
