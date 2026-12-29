import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState, type MouseEvent } from "react";
import {
  Button, Callout, Caption, Cluster, Drawer, Pill, Stack, Text, TextLink,
} from "@slashsuite/ui-react";
import { GroupPicker, groupSearch } from "../components/GroupPicker.tsx";
import { ticketHref } from "../lib/ticketHref.ts";
import { getFocus } from "../server/focus.ts";
import type { FocusSection, FocusTicket, FocusView } from "../server/focus-view.ts";

export const Route = createFileRoute("/focus")({
  validateSearch: groupSearch,
  loader: () => getFocus(),
  headers: () => ({ "Cache-Control": "private, no-store" }),
  component: TodayFocus,
});

const sections = {
  next: { title: "Up next", hint: "Queue order within each project", empty: "No queued focus work in this scope.", tone: "accent" },
  active: { title: "In progress", hint: "Builds, checks and blocked work in flight", empty: "No focus work in progress in this scope.", tone: "info" },
  review: { title: "Awaiting review", hint: "Review, QA and pending closure", empty: "No focus work awaiting review in this scope.", tone: "warn" },
  done: { title: "Completed today", hint: "Closed today with the focus tag still present", empty: "No confirmed focus closures in this scope.", tone: "positive" },
} as const;
const tallyColors = { next: "text-violet-600", active: "text-blue-600", review: "text-amber-800", done: "text-emerald-700" };
const sectionKeys = Object.keys(sections) as FocusSection[];

type CurrentFocus = Extract<FocusView, { state: "current" }>;
type DrawerTicket = CurrentFocus["plan"] | FocusTicket | FocusTicket["dependencies"][number];

function TodayFocus() {
  const view = Route.useLoaderData();
  const date = view.state === "unavailable" ? null : (
    <div className="text-right text-sm">
      <time dateTime={view.date} className="block font-semibold">
        {new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "UTC" }).format(new Date(`${view.date}T12:00:00Z`))}
      </time>
      <Caption tone="muted">{view.timeZone}</Caption>
    </div>
  );
  return (
    <>
      <header className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold tracking-tight">Today’s Focus</h1>
          {view.state !== "unavailable" && <Caption tone="muted">Day plan and focus queue for @{view.handle}</Caption>}
        </div>
        {date}
      </header>
      {view.state === "current" ? <CurrentPlan view={view} /> : (
        <Callout>
          <Stack gap="sm">
            <p className="text-sm font-semibold">{view.state === "unavailable" ? "Focus account unavailable" : "No day plan for today"}</p>
            <Text tone="muted">{view.state === "unavailable"
              ? "Sign in with the dashboard account configured for day planning."
              : view.state === "stale"
                ? view.previousDate ? `The last open plan is dated ${view.previousDate}.` : "The open plan could not be confirmed for today."
                : "Open work is still available in Queue."}</Text>
            <Link to="/queue" className="underline underline-offset-4">Open Queue</Link>
          </Stack>
        </Callout>
      )}
    </>
  );
}

function CurrentPlan({ view }: { view: CurrentFocus }) {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/focus" });
  const group = view.groups.find((entry) => entry.id === search.team) ?? view.all;
  const project = group.projects.find((entry) => entry.id === search.project) ?? null;
  const scopedProjects = new Set(project ? [project.id] : group.projects.map((entry) => entry.id));
  const visibleRows = view.rows.filter((row) => scopedProjects.has(row.project));
  const counts = Object.fromEntries(sectionKeys.map((key) => [key, visibleRows.filter((row) => row.section === key).length]));
  const [path, setPath] = useState<DrawerTicket[]>([]);
  const [drawerKey, setDrawerKey] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const backButton = useRef<HTMLButtonElement | null>(null);
  const drawerContent = useRef<HTMLDivElement | null>(null);
  const current = path.at(-1);
  const tickets = new Map(view.rows.map((row) => [row.id, row]));

  function show(item: DrawerTicket, event: MouseEvent<HTMLButtonElement>) {
    const next = tickets.get(item.id) ?? item;
    if (drawerContent.current?.contains(event.currentTarget)) {
      setPath([...path, next]);
      requestAnimationFrame(() => backButton.current?.focus());
    } else {
      // Escape restores the opener while the previous drawer can still be animating out.
      opener.current = event.currentTarget;
      setDrawerKey(key => key + 1);
      setPath([next]);
    }
  }

  function goBack() {
    const previous = current?.id;
    setPath(path.slice(0, -1));
    requestAnimationFrame(() => {
      const target = [...(drawerContent.current?.querySelectorAll<HTMLButtonElement>("[data-focus-dependency]") ?? [])]
        .find((button) => button.dataset.focusDependency === previous);
      target?.focus();
    });
  }

  function close() {
    setPath([]);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }

  return (
    <Stack gap="sm">
      <section aria-labelledby="plan-title" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 border-l-4 border-l-[var(--hc-accent)]! bg-white px-4 py-3">
        <div className="min-w-0">
          <span className="text-xs font-semibold text-violet-600">Day plan</span>
          <h2 id="plan-title" className="text-lg font-semibold wrap-anywhere">{view.plan.goal}</h2>
        </div>
        <Button variant="outline" size="sm" onClick={(event) => show(view.plan, event)}>Open plan</Button>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Caption tone="muted">{group.label}</Caption>
        <GroupPicker group={group} project={project} onChange={(next) => void navigate({ search: next })} />
      </div>
      <nav aria-label="Focus section counts" className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {sectionKeys.map((key) => (
          <a key={key} href={`#focus-${key}`} className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white p-2.5 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2">
            <span className={`min-w-6 text-center text-xl font-semibold tabular-nums ${tallyColors[key]}`}>{counts[key]}</span>{" "}
            {sections[key].title}
          </a>
        ))}
      </nav>
      {sectionKeys.map((key) => {
        const section = sections[key];
        return (
          <section key={key} tabIndex={-1} id={`focus-${key}`} aria-labelledby={`focus-${key}-title`} className="scroll-mt-20">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <Cluster gap="sm">
                <h2 id={`focus-${key}-title`} className="text-base font-semibold">{section.title}</h2>
                <Pill tone={section.tone} size="sm">{counts[key]}</Pill>
              </Cluster>
              <Caption tone="muted">{section.hint}</Caption>
            </div>
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              {counts[key] === 0 ? <p className="p-3 text-sm text-slate-500">{section.empty}</p>
                : group.projects.map((entry) => {
                  const rows = visibleRows.filter((row) => row.project === entry.id && row.section === key);
                  if (!rows.length) return null;
                  const team = view.groups.find((g) => g.projects.some((p) => p.id === entry.id));
                  return (
                    <div key={entry.id}>
                      <h3 className="border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-600">
                        {entry.label}{team && team.label !== entry.label && ` · ${team.label}`}
                      </h3>
                      <ul>
                        {rows.map((row) => (
                          <li key={row.id} className="border-b border-slate-200 px-3 py-2 last:border-b-0">
                            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1">
                              <button type="button" className="flex min-w-0 items-baseline gap-2 text-left text-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2" onClick={(event) => show(row, event)}>
                                <Pill size="sm" tone="accent">{row.ref ?? row.id}</Pill>
                                <span className="wrap-anywhere">{row.title}</span>
                              </button>
                              <Cluster gap="xs">
                                {key === "next" && row.priority && <Pill size="sm">{row.priority}</Pill>}
                                <Pill size="sm" tone={row.label === "Blocked" || row.label === "Dependency open" ? "danger" : section.tone}>{row.label}</Pill>
                                {row.blockedVerdict && row.label !== "Blocked" && <Pill size="sm" tone="danger">Blocked verdict</Pill>}
                              </Cluster>
                            </div>
                            {row.blockReason && <Caption tone="muted">{row.blockReason}</Caption>}
                            {row.dependencies.length > 0 && (
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                                Open dependencies
                                {row.dependencies.map((item) => (
                                  <button key={item.id} type="button" className="text-violet-600 underline underline-offset-4" onClick={(event) => show(item, event)}>{item.ref ?? item.id}</button>
                                ))}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
            </div>
          </section>
        );
      })}
      {current && (
        <Drawer key={drawerKey} title={"goal" in current ? current.goal : current.title} description={current.ref ?? current.id} closeLabel="Close ticket" onClose={close}
          footer={<TextLink href={ticketHref(current.ref ?? current.id)}>Open full ticket</TextLink>}>
          <div ref={drawerContent}>
            <Stack gap="sm">
              {path.length > 1 && <Button ref={backButton} variant="outline" size="sm" onClick={goBack}>Back to ticket</Button>}
              {"goal" in current ? <Text tone="muted">{view.date} · Day plan</Text>
                : "section" in current && current.section === "done" ? <Text>Completed at {current.label} · {view.timeZone}</Text>
                : <Text>Status: {"label" in current ? current.label : current.status}</Text>}
              {"blockReason" in current && current.blockReason && <Text>{current.blockReason}</Text>}
              {"dependencies" in current && current.dependencies.length > 0 && (
                <Stack gap="xs">
                  <p className="text-sm font-semibold">Open dependencies</p>
                  {current.dependencies.map((item) => (
                    <button key={item.id} type="button" data-focus-dependency={item.id} className="text-left text-sm underline underline-offset-4" onClick={(event) => show(item, event)}>
                      {item.ref ?? item.id} · {item.title}
                    </button>
                  ))}
                </Stack>
              )}
            </Stack>
          </div>
        </Drawer>
      )}
    </Stack>
  );
}
