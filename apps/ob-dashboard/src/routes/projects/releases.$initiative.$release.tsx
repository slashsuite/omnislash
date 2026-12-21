import { createFileRoute, notFound, Outlet, useMatches } from "@tanstack/react-router";
import { ReleaseHeader } from "../../components/jasper/ReleaseHeader.tsx";
import { getReleaseHeader } from "../../server/jasper/release-header.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release")({
  beforeLoad: ({ matches }) => {
    if (matches.at(-1)?.routeId === "/projects/releases/$initiative/$release") throw notFound();
  },
  loader: ({ params }) => getReleaseHeader({ data: params }),
  component: ReleaseLayout,
});

function ReleaseLayout() {
  const header = Route.useLoaderData();
  const current = useMatches({ select: matches => matches.at(-1)?.routeId.split("$release/")[1] ?? "" });
  return (
    <main className="mx-auto w-full max-w-[1180px] space-y-3 px-4 py-6 text-base wrap-anywhere">
      {header.kind === "ok" && <ReleaseHeader header={header} current={current} />}
      <Outlet />
    </main>
  );
}
