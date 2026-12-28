import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button, ButtonGroup, Callout, Card, Cluster, Disclosure, EmptyState, PageHeader, Pill, Stack, Text } from "@slashsuite/ui-react";
import {
  deleteSchedule,
  getSchedules,
  pauseSchedule,
  resumeSchedule,
  runScheduleNow,
  type ScheduledJobRun,
  type ScheduledJobWithRuns,
  type ScheduleWriteResult,
} from "../server/schedules.ts";
import { teamSearch, type TeamSearch } from "../components/GroupPicker.tsx";
import { whenText } from "../lib/when.ts";
import { useRealtime } from "../../../../platform/dashboard-kit/src/lib/useRealtime.ts";

// OS-312: the scheduled jobs `ob schedule` stores (OS-310), one card each: what it is, where it goes, when it runs
// next, how it last went, and its newest runs. Pause, resume, run now and delete are the CLI's own writes behind the
// kit's guard. Run now only makes the job due: the next `ob role tick` on a machine fires it, never this page.
// Live: the snapshot carries a schedules stamp (a job written, deleted or given a run moves it), and a push means the
// snapshot changed, so the list is fetched again.

export const Route = createFileRoute("/schedules")({
  validateSearch: (s: Record<string, unknown>): TeamSearch => teamSearch(s),
  loaderDeps: ({ search }) => ({ team: search.team }),
  loader: ({ deps }) => getSchedules({ data: { team: deps.team } }),
  component: Schedules,
});

type Tone = "positive" | "danger" | "accent" | "neutral";

/** The last-status pill's tone. */
export function statusTone(status: string | null): Tone {
  if (status === "succeeded") return "positive";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  return "neutral";
}

/** The most of a prompt a card shows before the full text is a click away. */
const PROMPT_PREVIEW = 120;

function preview(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > PROMPT_PREVIEW ? `${one.slice(0, PROMPT_PREVIEW - 1)}…` : one;
}

/** How a schedule reads: "every 15m", "cron 0 9 * * 1-5", "once at …". */
function scheduleText(j: ScheduledJobWithRuns): string {
  if (j.schedule_kind === "interval") return `every ${j.schedule_expr}`;
  if (j.schedule_kind === "once") return `once at ${j.schedule_expr}`;
  return `cron ${j.schedule_expr}`;
}

function Target({ j }: { j: ScheduledJobWithRuns }) {
  if (j.target_kind === "role") {
    return (
      <Stack gap="xs">
        <Text>
          Sends to <Text as="span" mono>{`${j.team}:${j.role}`}</Text>
        </Text>
        {j.prompt && <Text tone="muted">{preview(j.prompt)}</Text>}
      </Stack>
    );
  }
  return (
    <Stack gap="xs">
      <Text>
        Runs <Text as="span" mono>{j.command}</Text>
      </Text>
      <Text tone="muted">
        {j.host ? `on ${j.host}` : "on any machine"}
        {j.cwd ? ` in ${j.cwd}` : ""}
      </Text>
    </Stack>
  );
}

/** How often the relative times ("in 12 min") are read again, so they move without waiting for a realtime push. */
export const CLOCK_TICK_MS = 60_000;

/** One shared timer for every time on the page: started by the first subscriber, stopped with the last. */
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | null = null;
/** Counts the ticks from 1 on the client; the server and hydration read 0, so a mounted time renders again. */
let clockTicks = 1;

function subscribeClock(onTick: () => void): () => void {
  clockListeners.add(onTick);
  if (clockTimer === null) {
    clockTimer = setInterval(() => {
      clockTicks++;
      for (const l of clockListeners) l();
    }, CLOCK_TICK_MS);
  }
  return () => {
    clockListeners.delete(onTick);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

/**
 * A stored time as a person reads it ("3 h ago, Mon 09:00"), the ISO in its title. The server renders it in its own
 * timezone, so it renders again once mounted, in the viewer's, and again on each clock tick. A `next` time that has
 * passed reads "overdue".
 */
function When({ iso, next = false }: { iso: string; next?: boolean }) {
  // The tick count is read only to render again; whenText reads the clock itself.
  useSyncExternalStore(subscribeClock, () => clockTicks, () => 0);
  return (
    <time dateTime={iso} title={iso} suppressHydrationWarning>
      {whenText(iso, undefined, { next })}
    </time>
  );
}

function RunRow({ r }: { r: ScheduledJobRun }) {
  return (
    <Card tone="neutral" size="sm" aria-label={`Run ${r.id}`}>
      <Stack gap="xs">
        <Cluster gap="xs">
          <Pill size="lg" tone={statusTone(r.status)}>
            {r.status}
          </Pill>
          <Text as="span">
            Started <When iso={r.started_at} />
            {r.finished_at ? (
              <>
                , finished <When iso={r.finished_at} />
              </>
            ) : null}
          </Text>
        </Cluster>
        <Text tone="muted">
          {[r.host ? `host ${r.host}` : null, r.exit_code !== null ? `exit ${r.exit_code}` : null, r.role_message_id !== null ? `inbox message ${r.role_message_id}` : null]
            .filter(Boolean)
            .join(" · ") || "no host, exit code or message"}
        </Text>
        {r.output_tail && (
          <Stack gap="xs">
            <Text tone="muted">Output (last lines)</Text>
            {/* OS-315: a real preformatted block. Text preserveNewlines drops leading spaces and caps lines at 72ch, and
                CodeBlock is 12.5px; this keeps indentation and the full line, at 14px. */}
            <pre className="m-0 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm leading-normal whitespace-pre-wrap break-words text-slate-900">
              {r.output_tail}
            </pre>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

function JobCard({ j, team, onData }: { j: ScheduledJobWithRuns; team?: string | undefined; onData: (d: ScheduledJobWithRuns[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const run = async (fn: () => Promise<ScheduleWriteResult>) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fn();
      if (res.ok) onData(res.schedules);
      else setErr(res.error);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };
  const data = { data: team ? { name: j.name, team } : { name: j.name } };

  return (
    <Card
      title={j.name}
      titleStyle="name"
      status={
        <Pill size="lg" tone={j.enabled ? "positive" : "neutral"}>
          {j.enabled ? "enabled" : "paused"}
        </Pill>
      }
    >
      {/* OS-315: the actions sit under the title, not in the header beside it: on a phone they squeezed the name
          until it broke mid-word. */}
      <Stack gap="sm">
        {confirming ? (
          <ButtonGroup>
            <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
              Keep
            </Button>
            <Button tone="danger" disabled={busy} onClick={() => run(() => deleteSchedule(data))}>
              Delete {j.name}
            </Button>
          </ButtonGroup>
        ) : (
          <ButtonGroup>
            {j.enabled ? (
              <Button variant="outline" disabled={busy} onClick={() => run(() => pauseSchedule(data))}>
                Pause
              </Button>
            ) : (
              <Button variant="outline" disabled={busy} onClick={() => run(() => resumeSchedule(data))}>
                Resume
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy || !j.enabled}
              title={j.enabled ? "Make it due now: the next ob role tick fires it." : "Resume it first: a paused job does not run."}
              onClick={() => run(() => runScheduleNow(data))}
            >
              Run now
            </Button>
            <Button variant="outline" tone="danger" disabled={busy} onClick={() => setConfirming(true)}>
              Delete
            </Button>
          </ButtonGroup>
        )}
        {confirming && <Text tone="danger">Delete {j.name} and its run history? This cannot be undone.</Text>}
        <Cluster gap="xs">
          <Pill size="lg" tone="neutral">
            {j.target_kind}
          </Pill>
          <Text as="span" mono>
            {scheduleText(j)}
          </Text>
          {!j.respect_good_night && (
            <Pill size="lg" tone="warn">
              runs through good night
            </Pill>
          )}
          {j.only_while_building && (
            <Pill size="lg" tone="neutral">
              only while building
            </Pill>
          )}
        </Cluster>
        <Target j={j} />
        <Cluster gap="xs">
          <Text as="span" tone="muted">
            Next {!j.enabled ? "paused" : j.next_run_at ? <When iso={j.next_run_at} next /> : "never"}
          </Text>
          <Text as="span" tone="muted">
            Last {j.last_run_at ? <When iso={j.last_run_at} /> : "never"}
          </Text>
          {j.last_status && (
            <Pill size="lg" tone={statusTone(j.last_status)}>
              {j.last_status}
            </Pill>
          )}
          {j.consecutive_failures >= 2 && (
            <Pill size="lg" tone="danger">
              {j.consecutive_failures} failures in a row
            </Pill>
          )}
        </Cluster>
        {j.last_error && <Text tone="danger">{j.last_error}</Text>}
        {err && <Callout tone="danger">{err}</Callout>}
        <Disclosure summary={j.runs.length === 0 ? "No runs yet" : `Recent runs (${j.runs.length})`}>
          {j.runs.length === 0 ? (
            <Text tone="muted">It has not run yet.</Text>
          ) : (
            <Stack gap="xs">
              {j.runs.map((r) => (
                <RunRow key={r.id} r={r} />
              ))}
            </Stack>
          )}
        </Disclosure>
      </Stack>
    </Card>
  );
}

function Schedules() {
  const { team } = Route.useSearch();
  const initial = Route.useLoaderData();
  const [jobs, setJobs] = useState<ScheduledJobWithRuns[]>(initial);
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setJobs(initial);
  }
  const { snap } = useRealtime();

  useEffect(() => {
    if (!snap) return;
    let live = true;
    getSchedules({ data: { team } })
      .then((d) => live && setJobs(d))
      .catch(() => {}); // a refresh failure never blanks the view
    return () => {
      live = false;
    };
  }, [snap, team]);

  return (
    <>
      <PageHeader
        title="Schedules"
        description="The jobs ob schedule runs: a prompt to a team role, or a command on a machine. Run now makes a job due; the next ob role tick fires it."
      />
      {jobs.length === 0 ? (
        <EmptyState title="No scheduled jobs">
          <Text tone="muted">
            Add one with <Text as="span" mono>ob schedule add</Text>, for example a daily prompt to a team's architect.
          </Text>
        </EmptyState>
      ) : (
        <Stack>
          {jobs.map((j) => (
            <JobCard key={j.id} j={j} team={team} onData={setJobs} />
          ))}
        </Stack>
      )}
    </>
  );
}
