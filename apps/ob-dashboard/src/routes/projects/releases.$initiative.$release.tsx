import { createFileRoute, notFound, Outlet, useMatches } from "@tanstack/react-router";
import { ReleaseOverview } from "../../components/jasper/ReleaseOverview.tsx";
import { getReleaseOverview } from "../../server/jasper/release-overview.ts";
import { ReleaseHeader } from "../../components/jasper/ReleaseHeader.tsx";
import { getReleaseHeader } from "../../server/jasper/release-header.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release")({
  beforeLoad: ({ matches, location }): { overview: boolean } => {
    const last = matches.at(-1);
    const overview = last?.routeId === "/projects/releases/$initiative/$release";
    if (overview && last.pathname !== location.pathname.replace(/\/$/, "")) throw notFound();
    return { overview };
  },
  loader: async ({ params, context }) => context.overview
    ? await getReleaseOverview({ data: params }) : await getReleaseHeader({ data: params }),
  component: ReleaseLayout,
});

function ReleaseLayout() {
  const header = Route.useLoaderData();
  const current = useMatches({ select: matches => matches.at(-1)?.routeId.split("$release/")[1] ?? "" });
  return (
    <div className="mx-auto max-md:pt-0 w-full max-w-[1180px] space-y-3 px-4 py-6 text-base wrap-anywhere">
      {header.kind === "ok" && <ReleaseHeader header={header} current={current} />}
      {current ? <Outlet /> : header.kind === "ok" && "overview" in header
        ? <ReleaseOverview data={header} /> : <p>Release unavailable.</p>}
    </div>
  );
}
