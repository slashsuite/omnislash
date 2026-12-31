import { createFileRoute, notFound, Outlet, redirect } from "@tanstack/react-router";
import { getJasperSession } from "../server/jasper/session.ts";

export const Route = createFileRoute("/projects")({
  beforeLoad: async ({ location, context }) => {
    const person = context.scope === "test" ? context.testPerson : await getJasperSession();
    if (!person) throw redirect({ to: "/projects/sign-in", search: { returnTo: location.href } });
    if (context.scope === "test" && !person.staff) throw notFound();
    return { person };
  },
  notFoundComponent: () => <div>This page is not available to you.</div>,
  component: Outlet,
});
