import { createFileRoute, notFound } from "@tanstack/react-router";
import { Caption, Card, Cluster, PageHeader, Stack, TextLink } from "@slashsuite/ui-react";
import { ItemDetails } from "../../../../platform/dashboard-kit/src/components/ItemDrawer.tsx";
import { ticketHref } from "../lib/ticketHref.ts";
import { getTicket } from "../server/items.ts";

export const Route = createFileRoute("/tickets/$ref")({
  loader: async ({ params }) => {
    const ticket = await getTicket({ data: { id: params.ref } });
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
  const ref = ticket.ref ?? ticket.id;
  return (
    <Stack>
      <Cluster gap="sm">
        <TextLink href="/queue">Queue</TextLink>
        <TextLink href={ticketHref(ref)}>{ref}</TextLink>
        <Caption as="span">{ticket.type}</Caption>
      </Cluster>
      <PageHeader title={ticket.title} />
      <Card>
        <Stack gap="md">
          <ItemDetails detail={ticket} ticketHref={ticketHref} />
        </Stack>
      </Card>
    </Stack>
  );
}
