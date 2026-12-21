import { createFileRoute, Outlet, redirect, useMatches } from "@tanstack/react-router";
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
  if (test && !person.staff) return <main>This page is not available to you.</main>;
  return <>
    {test && <aside className="sticky top-0 z-50 flex items-center justify-center gap-6 bg-amber-300 px-4 py-2 text-slate-950">
      <strong>TEST</strong>
      <a className="underline" href="/projects/test">Test workspace</a>
      <a className="underline" href="/projects">Live workspace</a>
    </aside>}
    <Outlet />
  </>;
}
