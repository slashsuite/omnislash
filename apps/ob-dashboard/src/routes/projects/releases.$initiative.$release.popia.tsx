import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { getPopia, saveJasperPopia } from "../../server/jasper/popia.ts";
import { PopiaPage } from "../../components/jasper/PopiaPage.tsx";

export const Route = createFileRoute("/projects/releases/$initiative/$release/popia")({
  loader: async ({ params, location }) => {
    const view = await getPopia({ data: params });
    if (!view) throw redirect({ to: "/projects/sign-in", search: { returnTo: location.href } });
    return view;
  },
  component: Popia,
});

function Popia() {
  const router = useRouter();
  const view = Route.useLoaderData();
  if ("error" in view) return <p role="alert">{view.error}</p>;
  const { initiative, release, workspace, revision } = view;
  return <PopiaPage key={initiative + release + revision} view={view} reload={() => router.invalidate()}
    save={async action => {
      const result = await saveJasperPopia({ data: { initiative, release, workspace, revision, action } });
      if (!result) return "Sign in again to save.";
      if ("error" in result) return result.error;
      await router.invalidate();
    }} />;
}
