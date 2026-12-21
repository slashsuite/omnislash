import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { roleLine } from "../../lib/jasper-roles.ts";

export const Route = createFileRoute("/projects/my-work")({ component: () => <Jasper base="/projects" /> });

export function Jasper({ base }: { base: "/projects" | "/projects/test" }) {
  const { person } = getRouteApi("/projects").useRouteContext();
  return (
    <main className="mx-auto max-w-lg space-y-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">My work</h1>
      <p>{`Signed in as ${person.name} (${person.email})`}</p>
      <p>{roleLine(person.staff)}</p>
      <form method="post" action="/projects/auth/sign-out">
        <button className="cursor-pointer underline" type="submit">Sign out</button>
      </form>
      <nav className="flex flex-wrap gap-5 text-blue-300 underline">
        <a href={`${base}/requests/new`}>New request</a>
        <a href={base}>Projects</a>
        <a href={`${base}/steering`}>Steering</a>
        {base === "/projects" && <a href="/projects/test">Test workspace</a>}
      </nav>
    </main>
  );
}
