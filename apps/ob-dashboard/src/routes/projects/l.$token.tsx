import { createFileRoute } from "@tanstack/react-router";
import { getJasperLink } from "../../server/jasper/link.ts";

export const Route = createFileRoute("/projects/l/$token")({
  loader: ({ params }) => getJasperLink({ data: params.token }),
  gcTime: 0,
  component: JasperLink,
});

function JasperLink() {
  const link = Route.useLoaderData();
  if (!link) return <main className="mx-auto max-w-lg px-6 py-16">This link is not available to you.</main>;
  const { ref, received_at, source, detail_state, body } = link.incident;
  return (
    <main className="mx-auto max-w-lg space-y-6 px-6 py-16">
      <h1 className="text-2xl font-semibold">Incident {ref}</h1>
      <p>Received <time dateTime={received_at}>{received_at}</time></p>
      <p>{source === "staff" ? "Raised by staff" : "Raised from an operator alert"}</p>
      <p>Details: {detail_state}</p>
      {body && <p className="whitespace-pre-wrap break-words">{body}</p>}
    </main>
  );
}
