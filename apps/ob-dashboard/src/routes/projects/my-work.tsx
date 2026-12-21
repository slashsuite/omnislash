import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { MyWork } from "../../components/jasper/MyWork.tsx";
import { getMyWork, type Work } from "../../server/jasper/my-work.ts";
import { roleLine } from "../../lib/jasper-roles.ts";

export const Route = createFileRoute("/projects/my-work")({
  loader: () => getMyWork({ data: "live" }),
  gcTime: 0,
  component: () => <Jasper data={Route.useLoaderData()} />,
});

export function Jasper({ data }: { data: Work | null }) {
  const { person } = getRouteApi("/projects").useRouteContext();
  return (
    <main className="mx-auto w-full max-w-[1180px] space-y-3 p-4 text-base [overflow-wrap:anywhere]">
      <h1 className="text-2xl font-semibold">My work</h1>
      <p>{`Signed in as ${person.name} (${person.email})`}</p>
      <p>{roleLine(person.staff)}</p>
      <MyWork data={data} />
    </main>
  );
}
