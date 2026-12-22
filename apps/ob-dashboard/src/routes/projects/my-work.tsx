import { createFileRoute } from "@tanstack/react-router";
import { MyWork } from "../../components/jasper/MyWork.tsx";
import { getMyWork, type Work } from "../../server/jasper/my-work.ts";

export const Route = createFileRoute("/projects/my-work")({
  loader: () => getMyWork({ data: "live" }),
  gcTime: 0,
  component: () => <Jasper base="/projects" data={Route.useLoaderData()} />,
});

export function Jasper({ base, data }: { base: string; data: Work | null }) {
  return (
    <div className="mx-auto max-md:pt-0 w-full max-w-[1180px] space-y-3 p-4 text-base [overflow-wrap:anywhere]">
      <h1 className="text-3xl font-semibold">My work</h1>
      <MyWork base={base} data={data} />
    </div>
  );
}
