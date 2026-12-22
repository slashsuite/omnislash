import { SidebarLayout } from "@slashsuite/ui-react";
import { JasperSidebar } from "../components/jasper/JasperSidebar.tsx";
import { createFileRoute, Outlet, redirect, useLocation } from "@tanstack/react-router";
import { useTestWorkspace } from "../lib/use-test-workspace.ts";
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
  const test = useTestWorkspace();
  const path = useLocation({ select: location => location.pathname });
  return <div className="mx-auto w-full max-w-[1400px] px-4 py-4 md:px-6">
    <SidebarLayout asideLabel="Menu" aside={<JasperSidebar path={path} test={test} person={person} />}>
      {test && !person.staff ? <div>This page is not available to you.</div> : (
        // Release pages already have 1rem phone gutters. A second inset clips Scoped gate.
        <div className={path.startsWith("/projects/releases/") ? "max-md:-mx-4" : undefined}>
          <Outlet />
        </div>
      )}
    </SidebarLayout>
  </div>;
}
