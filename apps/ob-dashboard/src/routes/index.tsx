import { ticketHref } from "../lib/ticketHref.ts";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Caption, Card, Cluster, ListRow, PageHeader, Pill, Stack, Text } from "@slashsuite/ui-react";
import { ItemDrawer } from "../../../../platform/dashboard-kit/src/components/ItemDrawer.tsx";
import { useRealtime } from "../../../../platform/dashboard-kit/src/lib/useRealtime.ts";
import type { AgentRow } from "../../../../platform/dashboard-kit/src/lib/types.ts";
import { getHome, getItem, setTodayRank, transitionItem } from "../server/items.ts";
import { teamSearch, type TeamSearch } from "../components/GroupPicker.tsx";

// OS-24 (OB-2199 step 8): the OB dashboard's home. "To review" is the live snapshot's needs_review (the builders
// parked on a human), each row opening its ticket in the shared item drawer; the focus list is the snapshot's
// ranked focus (items with a today rank), each row opening that item. The loader gives the first paint; a live
// push replaces both lists. The drawer's start / close / rank go through src/server/items.ts.

export const Route = createFileRoute("/")({
  validateSearch: (s: Record<string, unknown>): TeamSearch => teamSearch(s),
  loader: () => getHome(),
  component: Home,
});

function ReviewRow({ a, onOpen }: { a: AgentRow; onOpen: (id: string) => void }) {
  const label = <Text as="span" lines={1}>{a.note ?? a.branch ?? a.id}</Text>;
  const leading = <Pill tone="warn">{a.ticket ?? a.id}</Pill>;
  // A builder registered without a ticket has nothing to open; its row still shows.
  if (!a.ticket) return <ListRow size="sm" leading={leading}>{label}</ListRow>;
  const ticket = a.ticket;
  return (
    <ListRow size="sm" leading={leading} onClick={() => onOpen(ticket)}>
      {label}
    </ListRow>
  );
}

function Home() {
  const { team } = Route.useSearch();
  const initial = Route.useLoaderData();
  const { snap } = useRealtime();
  const s = snap?.status ?? initial;
  const router = useRouter();
  const [openId, setOpenId] = useState<string | null>(null);
  const needsReview = team ? s.needs_review.filter((a) => a.team === team) : s.needs_review;
  // buildStatus already ranks focus (today_rank ascending, ranked items only).
  const focus = team ? s.focus.filter((item) => item.team === team) : s.focus;

  return (
    <>
      <PageHeader title="OmniSlash" description="What is waiting on you: builders parked on your answer, and today's ranked focus." />
      {/* Always shown and always bare /projects: the projects pages handle sign-in and their own workspaces. */}
      <p className="mb-4 text-base">
        <a className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2" href="/projects">
          Projects
        </a>
      </p>
      <Stack>
        <Card title="To review" count={needsReview.length} flush={needsReview.length > 0}>
          {needsReview.length === 0 ? (
            <Text tone="muted">Nothing to review: no builder is waiting on you.</Text>
          ) : (
            <Stack divided>
              {needsReview.map((a) => (
                <ReviewRow key={a.id} a={a} onOpen={setOpenId} />
              ))}
            </Stack>
          )}
        </Card>

        <Card title="Focus" count={focus.length} flush={focus.length > 0}>
          {focus.length === 0 ? (
            <Text tone="muted">No ranked focus: add an item to Today from its drawer.</Text>
          ) : (
            <Stack divided>
              {focus.map((item) => (
              <ListRow
                key={item.id}
                size="sm"
                onClick={() => setOpenId(item.id)}
                leading={
                  <Caption as="span" tone="muted" mono numeric>
                    {item.today_rank}
                  </Caption>
                }
                trailing={
                  item.status === "blocked" ? (
                    <Cluster gap="xs">
                      <Pill tone="danger">blocked</Pill>
                      {item.block_owner && <Caption as="span" tone="muted">{item.block_owner}</Caption>}
                    </Cluster>
                  ) : (
                    <Caption as="span" tone="muted">{item.status}</Caption>
                  )
                }
              >
                <Text as="span" lines={1}>{item.title}</Text>
              </ListRow>
              ))}
            </Stack>
          )}
        </Card>
      </Stack>
      <ItemDrawer
        ticketHref={ticketHref}
        itemId={openId}
        onClose={() => {
          setOpenId(null);
          // A drawer write changes the lists; re-read them so the page is right even with the live socket down.
          void router.invalidate();
        }}
        getItem={getItem}
        transitionItem={transitionItem}
        setTodayRank={setTodayRank}
      />
    </>
  );
}
