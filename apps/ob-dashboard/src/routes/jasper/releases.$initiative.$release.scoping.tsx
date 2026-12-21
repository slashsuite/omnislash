import { createFileRoute, useRouter } from "@tanstack/react-router";
import { ScopingPage } from "../../components/jasper/ScopingPage.tsx";
import { getScoping, saveJasperScoping } from "../../server/jasper/scoping.ts";

export const Route = createFileRoute("/jasper/releases/$initiative/$release/scoping")({
  loader: ({ params }) => getScoping({ data: { initiative: params.initiative, release: params.release } }),
  component: Scoping,
});

function Scoping() {
  const result = Route.useLoaderData();
  const router = useRouter();
  const params = Route.useParams();
  return <ScopingPage view={result.signedIn ? result.view : null} notice={"notice" in result ? result.notice : undefined}
    editor={"records" in result ? { records: result.records,
      save: change => saveJasperScoping({ data: { ...change, initiative: params.initiative, release: params.release, workspace: result.workspace } }),
      reload: () => router.invalidate(),
    } : undefined} />;
}
