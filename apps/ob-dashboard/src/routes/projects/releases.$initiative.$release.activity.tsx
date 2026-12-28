import { createFileRoute } from "@tanstack/react-router";
import { ReleaseActivity } from "../../components/jasper/ReleaseActivity.tsx";
import { getReleaseActivity } from "../../server/jasper/release-activity.ts";

export const Route = createFileRoute("/projects/releases/$initiative/$release/activity")({
  loader: ({ params }) => getReleaseActivity({ data: params }),
  component: ActivityPage,
});

function ActivityPage() {
  const params = Route.useParams();
  return <ReleaseActivity key={params.initiative + "/" + params.release} {...params} data={Route.useLoaderData()} />;
}
