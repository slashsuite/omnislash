import { useEffect, useState, type ChangeEvent } from "react";
import {
  Text,
  Button,
  ButtonGroup,
  Callout,
  Cluster,
  Divider,
  Drawer,
  Field,
  Input,
  KeyValue,
  KeyValueList,
  Overline,
  Pill,
  Stack,
  TextLink,
} from "@slashsuite/ui-react";
import { TicketOverview } from "./TicketOverview.tsx";
import { fmtDateTime } from "../lib/localTime.ts";
import type { ItemDetail } from "../lib/types.ts";








const STATUS_LABEL: Record<string, string> & { blocked: string } = {
  in_progress: "Start",
  ready: "Ready",
  merged: "Merged",
  qa_ready: "QA ready",
  qa: "QA",
  qa_rework: "QA rework",
  done: "Close",
  blocked: "Block…",
};

type Transition = "start" | "ready" | "close" | "reopen" | "unblock" | "move";


const STATUS_ACTION: Record<string, Transition> = { in_progress: "start", ready: "ready", done: "close" };



type GetItemFn = (args: { data: { id: string } }) => Promise<ItemDetail>;
type TransitionItemFn = (args: {
  data: { id: string; action: Transition | "block"; reason?: string; to?: string };
}) => Promise<ItemDetail>;
type SetTodayRankFn = (args: { data: { id: string; rank: number | null } }) => Promise<ItemDetail>;

interface ItemDrawerProps {
  itemId: string | null;
  ticketHref?: (id: string) => string;
  onClose: () => void;
  getItem: GetItemFn;
  transitionItem: TransitionItemFn;
  setTodayRank: SetTodayRankFn;
}



export function ItemDrawer(props: ItemDrawerProps) {
  return <ItemDrawerBody key={props.itemId ?? ""} {...props} />;
}

function ItemDrawerBody({ itemId, ticketHref, onClose, getItem, transitionItem, setTodayRank }: ItemDrawerProps) {
  const [detail, setDetail] = useState<ItemDetail | null>(null);

  const [loading, setLoading] = useState(Boolean(itemId));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [rank, setRank] = useState("");
  const [showBlock, setShowBlock] = useState(false);

  useEffect(() => {
    if (!itemId) return;
    let live = true;
    getItem({ data: { id: itemId } })
      .then((d) => {
        if (live) setDetail(d);
      })
      .catch((e) => {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [itemId, getItem]);

  if (!itemId) return null;

  const run = async (fn: () => Promise<ItemDetail>, after?: () => void) => {
    setBusy(true);
    setErr(null);
    try {
      setDetail(await fn());
      after?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const doTransition = (action: Transition, to?: string) =>
    run(() => transitionItem({ data: { id: itemId, action, ...(to ? { to } : {}) } }));



  const buttons: { key: string; label: string; primary: boolean; run: () => void; pressed?: boolean }[] = [];
  if (detail?.status === "blocked") {
    buttons.push({ key: "unblock", label: "Unblock", primary: true, run: () => void doTransition("unblock") });
  }
  for (const status of detail?.valid_next ?? []) {
    if (status === "blocked") {
      buttons.push({ key: status, label: STATUS_LABEL.blocked, primary: false, pressed: showBlock, run: () => setShowBlock((v) => !v) });
    } else if (status === "open") {
      const reopen = detail?.status === "done";
      buttons.push({
        key: status,
        label: reopen ? "Reopen" : "Back to open",
        primary: false,
        run: () => void (reopen ? doTransition("reopen") : doTransition("move", "open")),
      });
    } else {
      const action = STATUS_ACTION[status];
      buttons.push({
        key: status,
        label: STATUS_LABEL[status] ?? status,
        primary: status === "in_progress" && detail?.status !== "blocked",
        run: () => void (action ? doTransition(action) : doTransition("move", status)),
      });
    }
  }

  const doBlock = () => {
    if (!reason.trim()) {
      setErr("Block needs a reason.");
      return;
    }
    void run(
      () => transitionItem({ data: { id: itemId, action: "block", reason: reason.trim() } }),
      () => {
        setShowBlock(false);
        setReason("");
      },
    );
  };

  const doToday = () => {
    const n = rank.trim() === "" ? null : Number(rank);
    if (n !== null && !Number.isInteger(n)) {
      setErr("Rank must be a whole number (or blank for the next slot).");
      return;
    }
    void run(() => setTodayRank({ data: { id: itemId, rank: n } }), () => setRank(""));
  };


  return (
    <Drawer
      title={detail?.title ?? (loading ? "Loading…" : "Item")}
      onClose={onClose}
      footer={
        detail && (
          <Stack gap="sm" width="full">
            <ButtonGroup>
              {buttons.map((b) => (
                <Button
                  key={b.key}
                  variant={b.primary ? undefined : "outline"}
                  pressed={b.pressed}
                  onClick={b.run}
                  disabled={busy}
                >
                  {b.label}
                </Button>
              ))}
            </ButtonGroup>

            {showBlock && (
              <Cluster gap="xs">
                <Input
                  type="text"
                  width="fill"
                  value={reason}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setReason(e.target.value)}
                  placeholder="block reason…"
                />
                <Button onClick={doBlock} disabled={busy}>
                  Confirm block
                </Button>
              </Cluster>
            )}

            <Divider />
            <Cluster gap="xs">
              <Field label="today rank" layout="row">
                <Input
                  type="number"
                  value={rank}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setRank(e.target.value)}
                  placeholder="next"
                  size="sm" width="xs" numeric
                />
              </Field>
              <Button variant="outline" size="sm" onClick={doToday} disabled={busy}>
                Add to Today
              </Button>
            </Cluster>
          </Stack>
        )
      }
    >
      <Stack gap="md">
        {err && (
          <Callout tone="danger">{err}</Callout>
        )}

        {detail && <ItemDetails detail={detail} ticketHref={ticketHref} />}
      </Stack>
    </Drawer>
  );
}

export function ItemDetails({ detail, ticketHref, page = false, epic = false }: {
  page?: boolean;
  epic?: boolean;
  detail: ItemDetail;
  ticketHref?: ((id: string) => string) | undefined;
}) {
  const stamp = fmtDateTime;
  const fields = Object.entries(detail.detail ?? {}).filter(([k, v]) =>
    k !== "item_id" && k !== "pr_url" && v !== null && v !== undefined && v !== "");
  return (
    <TicketOverview key={detail.id} detail={detail} ticketHref={ticketHref} page={page} epic={epic}>
      <KeyValueList align="start">
        <KeyValue label="type">{[detail.type, detail.kind].filter(Boolean).join(" · ")}</KeyValue>
        <KeyValue label="priority">
          {detail.raised_by
            ? `${detail.effective_priority} (raised from ${detail.priority ?? "derived"}: blocks ${detail.raised_by})`
            : `${detail.effective_priority}${detail.priority ? " (explicit)" : " (derived)"}`}
        </KeyValue>
        <KeyValue label="project">{detail.project ?? "—"}</KeyValue>
        {detail.today_rank !== null && <KeyValue label="today">rank {detail.today_rank}</KeyValue>}
        {detail.status === "blocked" && (
          <KeyValue label="blocked">
            {detail.block_reason ?? "—"}
            {detail.block_owner ? ` (owner: ${detail.block_owner})` : ""}
          </KeyValue>
        )}
        <KeyValue label="created">{stamp(detail.created_at)}</KeyValue>
        <KeyValue label="updated">{stamp(detail.updated_at)}</KeyValue>
        {detail.closed_at && <KeyValue label="closed">{stamp(detail.closed_at)}</KeyValue>}
      </KeyValueList>

      {detail.tags.length > 0 && (
        <Cluster gap="xs">
          {detail.tags.map((t) => (
            <Pill key={t} tone="info">{t}</Pill>
          ))}
        </Cluster>
      )}

      {detail.linear?.url && (
        <TextLink href={detail.linear.url} external>
          {detail.linear.linear_id ?? "linear"}
          {detail.linear.cached_title ? ` — ${detail.linear.cached_title}` : ""}
        </TextLink>
      )}

      {fields.length > 0 && (
        <Stack gap="xs">
          <Overline as="h3" tone="muted">Detail</Overline>
          <KeyValueList align="start">
            {fields.map(([k, v]) => (
              <KeyValue key={k} label={k}>{String(v)}</KeyValue>
            ))}
          </KeyValueList>
        </Stack>
      )}

      {detail.links.length > 0 && (
        <Stack gap="xs">
          <Overline as="h3" tone="muted">Links</Overline>
          <Stack as="ul" gap="xs">
            {detail.links.map((link, i) => {
              const ref = /^\d+$/.test(link.other) ? "#" + link.other : link.other;
              return <li key={i}>
                <Text as="span" tone="muted">{link.direction === "out" ? "→" : "←"} {link.rel_type}</Text>{" "}
                {ticketHref ? <TextLink href={ticketHref(link.other)}>{ref}</TextLink> : <Text as="span">{ref}</Text>}
              </li>;
            })}
          </Stack>
        </Stack>
      )}

    </TicketOverview>
  );
}
