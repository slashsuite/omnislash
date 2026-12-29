import { useMemo, useState, type ReactNode } from "react";
import { Caption, Cluster, Pill, Stack, TextLink } from "@slashsuite/ui-react";
import { fmtDateTime } from "../lib/localTime.ts";
import { activity, label, ticketSummary } from "../lib/ticket-summary.ts";
import type { ItemDetail, TicketContext, TicketRow } from "../lib/types.ts";
import { TicketMarkdown } from "./TicketMarkdown.tsx";

const panel = "rounded-xl bg-indigo-500/10 dark:bg-indigo-300/10 p-4";
const split = "grid gap-5 @min-[35rem]:grid-cols-[1.22fr_1fr] @min-[35rem]:gap-8";
const heading = "font-semibold tracking-tight mb-2";
const line = "border-t border-current/15";

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return <details className={line}><summary className="cursor-pointer py-3 font-semibold">{title}</summary>
    <div className="pb-4 min-w-0">{children}</div></details>;
}

function Timeline({ entries }: { entries: ReturnType<typeof activity> }) {
  return <ol className="ml-1 border-l border-current/20 pl-4 text-sm space-y-3">
    {entries.map((e, i) => <li key={i} className="relative">
      <span className="absolute -left-5 top-1.5 size-2 rounded-full bg-indigo-500 dark:bg-indigo-300" />
      <time className="opacity-75 tabular-nums" dateTime={e.ts}>{fmtDateTime(e.ts)}</time>
      {e.actor && <> · {e.actor}</>}
      <div className="font-medium">{e.text}</div>
      {e.reason && <div>{e.reason}</div>}
    </li>)}
  </ol>;
}

type Href = (id: string) => string;

export function TicketRows({ rows, href }: { rows: (TicketRow & { phase?: string | null })[]; href: Href }) {
  return <ul>{rows.map(row => <li key={row.id} className={line + " py-3 flex flex-wrap items-baseline gap-3"}>
    <span className="font-mono text-sm">{row.ref ?? "#" + row.id}</span>
    <div className="flex-1 min-w-[50%] font-semibold"><TextLink href={href(row.ref ?? row.id)}>{row.title}</TextLink></div>
    <Caption as="span">{row.phase && label(row.phase) + " · "}{label(row.status)}</Caption>
  </li>)}</ul>;
}

function Epic({ epic, href }: { epic: NonNullable<TicketContext["epic"]>; href: Href }) {
  const { done, members } = epic;
  const counts = new Map<string, number>();
  for (const m of members) counts.set(m.status, (counts.get(m.status) ?? 0) + 1);
  const pending = members.filter(m => m.decision || m.blockers.length);
  return <>
    <section className={panel + " my-2"}>
      <h2 className={heading}>{done} of {members.length} tickets complete</h2>
      {!!members.length && <progress className="w-full h-2 accent-indigo-500" max={members.length} value={done} />}
      <Cluster gap="sm">{[...counts].map(([status, n]) => <span key={status}>{n} {label(status)}</span>)}</Cluster>
      {!!pending.length && <div className="mt-3">
        <h3 className={heading}>Decisions and blockers</h3>
        {pending.map(m => <div key={m.id}><TextLink href={href(m.ref ?? m.id)}>{m.ref ?? m.id}</TextLink>
          {" · "}{[m.decision === "merge" ? "Owner merge decision" : m.decision ? "Owner decision" : null,
            ...m.blockers.map(b => "Blocked by " + b)].filter(Boolean).join(" · ")}</div>)}
      </div>}
    </section>
    <section><h2 className={heading}>Tickets in this epic</h2>
      {members.length ? <TicketRows rows={members} href={href} /> : "No members yet."}</section>
  </>;
}

function dispatchRating(current: TicketContext["current"] | undefined) {
  if (!current) return "Complexity unavailable";
  const { complexity, tier } = current;
  const score = complexity && Number.isInteger(complexity) && complexity >= 1 && complexity <= 10 ? complexity : null;
  if (!score && !tier) return "Complexity not recorded";
  if (!score) return "Complexity · " + tier + " (score not recorded)";
  return "Dispatch complexity " + score + "/10 (" + (tier || "tier not recorded") + ")";
}

function ProgressStrip({ detail, closed }: { detail: ItemDetail; closed: boolean }) {
  const { phase, runId } = detail.context?.current ?? {};
  const steps = ["Ready", "Building", "Review", "Done"];
  const current = closed ? "Done"
    : phase === "queued" || phase === "launching" ? "Ready"
    : phase === "building" || phase === "updating_pr" ? "Building"
    : phase && ["reviewing", "pr_ci", "handed_off", "gating", "owner_merge_call"].includes(phase) ? "Review"
    : !phase && detail.status === "ready" ? "Ready" : null;
  // A later phase alone cannot prove that an earlier step happened.
  const past = new Set<string>();
  for (const move of detail.decisions ?? []) {
    if (runId == null || move.spinoff_row !== runId || move.kind !== "transition") continue;
    if (["queued", "launching"].includes(move.from) && move.to === "building") past.add("Ready");
    if (move.from === "building" && move.to === "handed-off") past.add("Building");
  }
  return <ol aria-label="Ticket progress" className="grid grid-cols-4 gap-1.5 mb-3 text-xs">
    {steps.map((step, index) => {
      const active = step === current;
      const complete = current && index < steps.indexOf(current) && past.has(step);
      const style = active ? "border-current font-bold"
        : complete ? "border-emerald-600 dark:border-emerald-400" : "border-current/20 opacity-75";
      return <li key={step} aria-current={active ? "step" : undefined} className={"border-t-4 pt-1.5 " + style}>
        {step}{complete && " ✓"}
      </li>;
    })}
  </ol>;
}

function Progress({ detail, recorded }: { detail: ItemDetail; recorded: ReactNode }) {
  const current = detail.context?.current;
  const closed = detail.closed_at || ["done", "merged", "archived"].includes(detail.status);
  const blockers = current?.blockers ?? (detail.status === "blocked" ? [detail.block_reason || "Blocked"] : []);
  const decision = current?.decision ?? (detail.tags.includes("needs-owner") ? "owner" : null);
  const phase = current?.phase;
  const steps: Record<string, string> = {
    queued: "Waiting to start", launching: "Starting work", reviewing: "Review in progress",
    pr_ci: "Waiting for pull request checks", updating_pr: "Updating the pull request",
    gating: "Verification in progress", handed_off: "Waiting for verification",
  };
  const next = closed ? "Closed" : blockers.length ? "Blocked by " + blockers.join(" · ")
    : decision ? "Waiting for the owner" : phase && steps[phase];
  const action = closed ? "No open decision" : decision === "merge" ? "Merge decision needed"
    : decision ? "Owner decision needed" : current ? "No decision recorded" : "Decision status unavailable";
  return <section className={panel + " my-2"}>
    <ProgressStrip detail={detail} closed={!!closed} />
    <div className="grid gap-3 @min-[35rem]:grid-cols-[1fr_auto]">
      <div><h2 className="font-semibold">Next step</h2>
        {next || recorded || (phase ? label(phase) + " · Next step not recorded" : "No next step recorded")}
        {!closed && current?.reason && !blockers.includes(current.reason) && <div>Reason · {current.reason}</div>}</div>
      <div className="border-current/20 border-t pt-2 @min-[35rem]:border-t-0 @min-[35rem]:pt-0 @min-[35rem]:border-l @min-[35rem]:pl-5">
        <h2 className="font-semibold">For you</h2>{action}</div>
    </div>
  </section>;
}

export function TicketOverview({ detail, ticketHref, page, epic, children }: {
  detail: ItemDetail;
  ticketHref?: Href | undefined;
  page?: boolean;
  epic?: boolean;
  children: ReactNode;
}) {
  const { context, body } = detail;
  const current = context?.current;
  const brief = useMemo(() => ticketSummary(body ?? ""), [body]);
  const history = activity(detail);
  const [raw, setRaw] = useState(false);
  const ref = detail.ref ?? detail.id;
  const displayRef = detail.ref ?? "#" + detail.id;
  const url = ticketHref?.(ref);
  const closed = detail.closed_at || ["done", "merged", "archived"].includes(detail.status);
  const owner = detail.detail?.owner;
  const assignee = detail.detail?.assignee || (!closed && current?.agent);
  const markdown = (source: string) => <TicketMarkdown ticketHref={ticketHref}
    body={brief.definitions ? source + "\n\n" + brief.definitions : source} />;
  return <div className="@container w-full min-w-0 [overflow-wrap:anywhere] text-[15px] leading-relaxed">
    <Stack gap="sm">
      <nav aria-label="Ticket" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
        {page && <TextLink href="/queue">Queue</TextLink>}
        {detail.project && <span>{detail.project}</span>}
        {context?.parents.map(p => <span key={p.id}>› {ticketHref ? <TextLink href={ticketHref(p.ref ?? p.id)}>{p.title}</TextLink> : p.title}</span>)}
        <span>› {url ? <TextLink href={url}>{displayRef}</TextLink> : displayRef}</span>
        {url && context?.epic && <TextLink href={epic ? url + "?view=ticket" : url}>{epic ? "View ticket" : "View epic"}</TextLink>}
        {url && detail.project && context && <span className="ml-auto flex gap-3">
          <TextLink href={url + "?view=epics"}>Epics</TextLink><TextLink href={url + "?view=ungrouped"}>Ungrouped</TextLink>
        </span>}
      </nav>
      {page && <h1 className="text-2xl @min-[35rem]:text-3xl font-bold leading-tight tracking-tight text-balance">{detail.title}</h1>}
      <Cluster gap="sm">
        {!closed && current?.phase && <strong className="text-indigo-700 dark:text-indigo-300">● {label(current.phase)}</strong>}
        <Pill tone={closed ? "positive" : detail.status === "blocked" ? "danger" : "neutral"}>{label(detail.status)}</Pill>
        <span>{label(detail.effective_priority)} priority</span>
        <strong>{dispatchRating(current)}</strong>
        {!!owner && <span>Owner · {owner}</span>}
        {!!assignee && <span>Assigned to {assignee}</span>}
        {!closed && current?.verdict && <span>Verdict · {label(current.verdict)}</span>}
      </Cluster>
      {brief.purpose && <div className={brief.purpose.length > 260 ? "max-w-[74ch] line-clamp-4" : "max-w-[74ch]"}>{markdown(brief.purpose)}</div>}
      {epic && context?.epic && ticketHref ? <Epic epic={context.epic} href={ticketHref} /> : <Progress detail={detail} recorded={brief.next && markdown(brief.next)} />}
      {(brief.success.length > 0 || history.length > 0 || brief.update) && <div className={brief.success.length && (history.length || brief.update) ? split : ""}>
        {!!brief.success.length && <section className="min-w-0 [&_.ticket-markdown>h2:first-child]:text-sm [&_.ticket-markdown>h2:first-child]:opacity-75"><h2 className={heading}>What success looks like</h2>
          {brief.success.map((s, i) => <div key={i}>{markdown(s)}</div>)}</section>}
        {(history.length > 0 || brief.update) && <section className="min-w-0"><h2 className={heading}>Latest changes</h2>
          {brief.update && <div className="mb-3 text-sm line-clamp-4"><b>Latest update</b> {brief.update}</div>}
          {!!history.length && <Timeline entries={history.slice(0, 3)} />}</section>}
      </div>}
      {brief.remaining && markdown(brief.remaining)}
      <div>
        {brief.drilled.map((s, i) => <Fold title="Drilled (technical details)" key={i}>{markdown(s)}</Fold>)}
        <Fold title="Scope and related work">
          <Stack gap="sm">{brief.scope.map((s, i) => <div key={i}>{markdown(s)}</div>)}{children}</Stack>
        </Fold>
        {!!detail.prs.length && <Fold title="Evidence · Pull requests">
          <ul>{detail.prs.map((p, i) => {
            const [repo, number] = p.pr.includes("#") ? p.pr.split("#") : ["", p.pr];
            return <li key={i}><Cluster gap="xs">{repo && <span>{repo}</span>}
              {p.url ? <TextLink href={p.url} external>#{number}</TextLink> : <strong>#{number}</strong>}
              {p.latest_type && <Caption as="span">{p.latest_type}</Caption>}</Cluster></li>;
          })}</ul>
        </Fold>}
        {brief.notesBody && <Fold title="Dated updates">{markdown(brief.notesBody)}</Fold>}
        {!!history.length && <Fold title="Available history">
          <p className="mb-3">Up to 50 recent events and 50 recent decisions.</p>
          <Timeline entries={history} />
        </Fold>}
        {body?.trim() && <details className={line} onToggle={e => setRaw(e.currentTarget.open)}>
          <summary className="cursor-pointer py-3 font-semibold">Original source</summary>
          {raw && <pre className="whitespace-pre-wrap text-sm">{body}</pre>}
        </details>}
      </div>
    </Stack>
  </div>;
}
