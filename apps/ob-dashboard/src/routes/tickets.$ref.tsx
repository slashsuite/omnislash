import { createFileRoute, notFound } from "@tanstack/react-router";
import { Cluster, PageHeader, Stack, TextLink } from "@slashsuite/ui-react";
import { ItemDetails } from "../../../../platform/dashboard-kit/src/components/ItemDrawer.tsx";
import { TicketRows } from "../../../../platform/dashboard-kit/src/components/TicketOverview.tsx";
import { ticketHref } from "../lib/ticketHref.ts";
import { getTicket } from "../server/items.ts";

export const Route = createFileRoute("/tickets/$ref")({
  validateSearch: (s: Record<string, unknown>): { view?: "ticket" | "epic" | "epics" | "ungrouped" } =>
    s.view === "ticket" || s.view === "epic" || s.view === "epics" || s.view === "ungrouped" ? { view: s.view } : {},
  loaderDeps: ({ search }) => ({ view: search.view }),
  loader: async ({ params, deps }) => {
    const ticket = await getTicket({ data: { id: params.ref, directory: deps.view ?? "" } });
    if (!ticket) throw notFound();
    return ticket;
  },
  head: ({ loaderData }) => ({
    meta: [{ title: loaderData
      ? `${loaderData.ref ?? loaderData.id} · ${loaderData.title} · OmniSlash`
      : "Ticket · OmniSlash" }],
  }),
  notFoundComponent: () => (
    <Stack>
      <PageHeader title="Ticket not found" />
      <TextLink href="/queue">Go to queue</TextLink>
    </Stack>
  ),
  component: TicketPage,
});

function TicketPage() {
  const ticket = Route.useLoaderData();
  const { view } = Route.useSearch();
  const url = ticketHref(ticket.ref ?? ticket.id);
  const rows = ticket.context?.directory;
  return <div className="w-full max-w-[950px] min-w-0 mx-auto [overflow-wrap:anywhere]">
    {rows ? <Stack>
      <Cluster gap="sm">
        <TextLink href="/queue">Queue</TextLink>
        <TextLink href={url}>{ticket.ref ?? ticket.id}</TextLink>
        <TextLink href={url + "?view=epics"}>Epics</TextLink>
        <TextLink href={url + "?view=ungrouped"}>Ungrouped</TextLink>
      </Cluster>
      <PageHeader title={ticket.project + " · " + (view === "epics" ? "Epics" : "Ungrouped")} />
      {rows.length ? <TicketRows rows={rows} href={ticketHref} /> : <p>No tickets in this group.</p>}
    </Stack> : <ItemDetails detail={ticket} ticketHref={ticketHref} page epic={!!ticket.context?.epic && view !== "ticket"} />}
  </div>;
}
