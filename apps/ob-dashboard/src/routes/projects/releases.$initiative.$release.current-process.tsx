import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { CurrentProcessPage } from "../../components/jasper/CurrentProcessPage.tsx";
import { getCurrentProcess, saveCurrentProcess } from "../../server/jasper/current-process.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release/current-process")({
  loader: async ({ params, location }) => {
    const view = await getCurrentProcess({ data: params });
    if (!view) throw redirect({ to: "/projects/sign-in", search: { returnTo: location.href } });
    return view;
  },
  component: CurrentProcess,
});

function CurrentProcess() {
  const view = Route.useLoaderData();
  const params = Route.useParams();
  const router = useRouter();
  if (view.kind === "denied") return <p>Active staff account required.</p>;
  if (view.kind !== "ok") return <p>Current process unavailable for this release.</p>;
  const scope = { ...params, workspace: view.workspace, revision: view.record.revision };
  const save = async (data: Parameters<typeof saveCurrentProcess>[0]["data"]) => {
    try {
      const result = await saveCurrentProcess({ data });
      if (!result) return "Sign in again.";
      if ("error" in result) return result.error;
      await router.invalidate();
      return "";
    } catch {
      return "Could not confirm this change. Reload before retrying.";
    }
  };
  return (
    <CurrentProcessPage
      key={JSON.stringify(scope)}
      view={view}
      params={params}
      submit={(action) => save({ ...scope, ...action })}
      saveBaseline={(action) => save({ ...params, workspace: view.workspace, version: view.baseline.version, action })}
    />
  );
}
