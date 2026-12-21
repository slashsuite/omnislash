import { ProjectEmpty } from "../../components/jasper/ProjectEmpty.tsx";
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
  if (view.kind === "denied") return <ProjectEmpty title="Active staff account required."><p>Use Projects in the sidebar to return.</p></ProjectEmpty>;
  if (view.kind === "early") {
    const base = `/projects/releases/${params.initiative}/${params.release}`;
    return view.state === "active"
      ? <ProjectEmpty title="Current process unavailable" link={{ href: base + "/intake", label: "Open Intake" }}>
          <p>After the sponsor starts discovery, the PM drafts how the work is done today.</p>
        </ProjectEmpty>
      : <ProjectEmpty title="Current process unavailable" link={{ href: base, label: "Open Overview" }}>
          <p>This release is {view.state}. Discovery requires an active release.</p>
        </ProjectEmpty>;
  }
  if (view.kind !== "ok") return <ProjectEmpty title="Current process unavailable for this release.">
    <p>Use Projects in the sidebar to find an available release.</p>
  </ProjectEmpty>;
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
