import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { roleLine } from "../../lib/jasper-roles.ts";

export const Route = createFileRoute("/projects/my-work")({ component: () => <Jasper base="/projects" /> });

export function Jasper(_props: { base: "/projects" | "/projects/test" }) {
  const { person } = getRouteApi("/projects").useRouteContext();
  return (
    <main className="mx-auto max-w-lg space-y-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">My work</h1>
      <p>{`Signed in as ${person.name} (${person.email})`}</p>
      <p>{roleLine(person.staff)}</p>
    </main>
  );
}
