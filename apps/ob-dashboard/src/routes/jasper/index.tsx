import { createFileRoute } from "@tanstack/react-router";
import { roleLine } from "../../lib/jasper-roles.ts";

export const Route = createFileRoute("/jasper/")({ component: Jasper });

function Jasper() {
  const { person } = Route.useRouteContext();
  return (
    <main className="mx-auto max-w-lg space-y-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Jasper</h1>
      <p>{`Signed in as ${person.name} (${person.email})`}</p>
      <p>{roleLine(person.staff)}</p>
      <form method="post" action="/jasper/auth/sign-out">
        <button className="cursor-pointer underline" type="submit">Sign out</button>
      </form>
      <a href="/jasper/requests/new">New request</a>
    </main>
  );
}
