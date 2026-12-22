import { SidebarLayout } from "@slashsuite/ui-react";
import { JasperSidebar } from "../components/jasper/JasperSidebar.tsx";
import { createFileRoute, Outlet, redirect, useLocation, useMatches } from "@tanstack/react-router";
import { getJasperSession } from "../server/jasper/session.ts";

export const Route = createFileRoute("/projects")({
  beforeLoad: async ({ location }) => {
    const person = await getJasperSession();
    if (!person) throw redirect({ to: "/projects/sign-in", search: { returnTo: location.href } });
    return { person };
  },
  component: ProjectsLayout,
});

function ProjectsLayout() {
  const { person } = Route.useRouteContext();
  const test = useMatches({ select: matches => matches.some(({ routeId, loaderData }) =>
    routeId.startsWith("/projects/test/") ||
    (loaderData && typeof loaderData === "object" && "workspace" in loaderData && loaderData.workspace === "test")
  ) });
  const path = useLocation({ select: location => location.pathname });
  return <>
    {test && <aside className="sticky top-[var(--app-header,0px)] z-[5] bg-amber-300 px-4 py-2 text-center leading-6 text-slate-950">
      <strong>TEST</strong>
    </aside>}
    <div className={`mx-auto w-full max-w-[1400px] px-4 py-4 md:px-6 ${test ? "[--app-header:calc(3.5rem_+_1px_+_env(safe-area-inset-top)_+_2.5rem)]" : ""}`}>
      <SidebarLayout asideLabel="Menu" aside={<JasperSidebar path={path} test={test} person={person} />}>
        {test && !person.staff ? <div>This page is not available to you.</div> : (
          // Release pages already have 1rem phone gutters. A second inset clips Scoped gate.
          <div className={path.startsWith("/projects/releases/") ? "max-md:-mx-4" : undefined}>
            <Outlet />
          </div>
        )}
      </SidebarLayout>
    </div>
  </>;
}
