import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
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
  return <div className="w-full max-w-[1400px]">
    {test && !person.staff ? <div>This page is not available to you.</div> : <Outlet />}
  </div>;
}
