import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { getJasperSession } from "../server/jasper/session.ts";

export const Route = createFileRoute("/jasper")({
  beforeLoad: async ({ location }) => {
    const person = await getJasperSession();
    if (!person) throw redirect({ to: "/jasper/sign-in", search: { returnTo: location.href } });
    return { person };
  },
  component: Outlet,
});
