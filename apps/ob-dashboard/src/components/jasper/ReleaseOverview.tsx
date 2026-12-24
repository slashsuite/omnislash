import { Disclosure } from "@slashsuite/ui-react";
import { StatusPill } from "./StatusPill.tsx";
import type { getReleaseOverview } from "../../server/jasper/release-overview.ts";

type Data = Extract<Awaited<ReturnType<typeof getReleaseOverview>>, { kind: "ok" }>;
const areas = { intake: "Intake", scoping: "Scoping" };
const unavailable = "Unavailable";

export function ReleaseOverview({ data }: { data: Data }) {
  const { initiative, release, workspace, stage, state, stageName, overview } = data;
  const { days, intake, scoping, questions, questionTotal, blocking, nextQuestions, questionOwners, scope } = overview;
  const base = `/projects/releases/${initiative}/${release}/`;
  const register = base + "scoping?register=questions";
  const progress = [
    ["Intake review", intake],
    ["Freeze readiness", scoping],
    ["Scope decisions", scope && { passed: scope.in + scope.out, total: scope.total }],
    ["Question closure", questions !== null && questionTotal !== null
      ? { passed: questionTotal - questions, total: questionTotal } : null],
  ] as const;
  const split: Record<string, Part[] | null> = {
    "Scope decisions": scope && [
      ["In", scope.in, "bg-emerald-500"],
      ["Out", scope.out, "bg-amber-500"],
      ["Undecided", scope.total - scope.in - scope.out, "bg-current/15"],
    ],
    "Question closure": questions !== null && questionTotal !== null && blocking !== null ? [
      ["Closed", questionTotal - questions, "bg-emerald-500"],
      ["Not blocking", questions - blocking, "bg-amber-500"],
      ["Blocking", blocking, "bg-red-500"],
    ] : null,
  };
  const steering = workspace === "test" ? "/projects/test/steering" : "/projects/steering";
  const [href, label] = stage === 1 ? [base + "intake", "Intake"]
    : stage === 2 ? [base + "current-process", "Current process"]
    : stage === 3 ? [base + "scoping", "Scoping"]
    : stage === 5 ? [steering, "Steering"] : [base + "gate", "Scoped gate"];
  const current = stage === 1 ? intake : stage === 3 ? scoping : undefined;
  const next = state === "paused" ? "Paused" : state === "closed" ? "Closed"
    : current === null ? unavailable : current?.waiting[0]?.text ?? "Open " + label;
  const score = (section: typeof intake) => section ? `${section.passed}/${section.total}` : unavailable;
  const activeIntake = stage === 1 && state === "active";
  const scopingCards = [
    ["Freeze readiness", score(scoping), base + "scoping"],
    ["Open questions", questions ?? unavailable, base + "scoping"],
    ["Scope", scope ? `${scope.in} in · ${scope.out} out` : unavailable, base + "scoping"],
  ] as const;
  const cards = activeIntake ? scopingCards : [
    ["Stage", `${stage} · ${stageName}`, href],
    ["Intake review", score(intake), base + "intake"],
    ...scopingCards,
    ["Next step", next, href],
  ] as const;
  const daysLabel = days === null ? "Days unknown" : days + (days === 1 ? " day" : " days");
  const questionList = (
    <section aria-labelledby="next-questions" className="min-w-0 rounded-lg border border-current/20 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="next-questions" className="text-xl font-semibold">Next questions</h2>
        <a className="text-sm underline underline-offset-4" href={register}>View all questions</a>
      </div>
      {!nextQuestions?.length ? <p className="mt-3">{nextQuestions ? "No open questions" : unavailable}</p> :
        <ol className="divide-y divide-current/15">
          {nextQuestions.map(({ key, title, blocking, owner, due, overdue }) => <li key={key}>
            <a href={register} className="block py-3 [overflow-wrap:anywhere]">
              <span className="flex flex-wrap items-center gap-2 text-sm">
                {key} {blocking && <StatusPill tone="hot">Blocking</StatusPill>}
                {owner && <span>{owner}</span>}
                {due && <time dateTime={due}>Due {due}</time>}
                {overdue && <StatusPill tone="hot">Overdue</StatusPill>}
              </span>
              <span className="underline underline-offset-4">{title}</span>
            </a>
          </li>)}
        </ol>}
    </section>
  );
  const progressSection = (
    <section aria-labelledby="progress" className="space-y-4 rounded-lg border border-current/20 p-4">
      <h2 id="progress" className="text-xl font-semibold">Progress</h2>
      {progress.map(([name, counts]) => <div key={name}>
        <div className="flex flex-wrap justify-between gap-x-2">
          <span>{name}</span>
          <span className="text-sm tabular-nums">{!counts ? unavailable : counts.total ? `${counts.passed}/${counts.total}` : "No items"}</span>
        </div>
        {counts && counts.total > 0 && (split[name] ? <SplitBar name={name} parts={split[name]} /> : (
          <div role="progressbar" aria-label={name} aria-valuemin={0} aria-valuenow={counts.passed}
            aria-valuemax={counts.total} className="mt-1 h-2 overflow-hidden rounded-full bg-current/15">
            <div className="h-full bg-emerald-500" style={{ width: counts.passed / counts.total * 100 + "%" }} />
          </div>
        ))}
      </div>)}
    </section>
  );
  const owners = questionOwners.length > 0 && (
    <section aria-labelledby="question-owners" className="rounded-lg border border-current/20 p-4">
      <h2 id="question-owners" className="text-xl font-semibold">Open questions by owner</h2>
      {questions !== null && questionOwners.reduce((sum, row) => sum + row.open, 0) > questions &&
        <p className="mt-1 text-sm">A question with more than one owner counts once for each owner.</p>}
      <ul className="mt-2 divide-y divide-current/15">
        {questionOwners.map(({ owner, open, blocking, overdue }) => <li key={owner ?? ""}>
          <a href={register + "&owner=" + encodeURIComponent(owner ?? "-")}
            className="flex min-h-11 flex-wrap text-base items-center justify-between gap-x-3 gap-y-1 py-2 [overflow-wrap:anywhere]">
            <span className="min-w-0 whitespace-pre-wrap underline underline-offset-4">{owner ?? "Unassigned"}</span>
            <span className="flex flex-wrap items-center gap-2 text-sm">
              {open} open
              {blocking > 0 && <StatusPill tone="hot">{`${blocking} blocking`}</StatusPill>}
              {overdue > 0 && <StatusPill tone="hot">{`${overdue} overdue`}</StatusPill>}
            </span>
          </a>
        </li>)}
      </ul>
    </section>
  );
  const figures = cards.map(([title, value, url]) => <a key={title} href={url}
      className="group rounded-lg border border-current/20 p-4 hover:bg-current/5">
      <span className="block underline-offset-4 group-hover:underline group-focus:underline">{title}</span>
      <strong className={`block mt-1 ${value === unavailable ? "text-base"
        : title === "Next step" ? "text-lg" : "text-2xl"}`}>{value}</strong>
      {title === "Stage" && <span className="block text-sm">{daysLabel}</span>}
    </a>);

  if (activeIntake) {
    const count = intake?.waiting.length;
    return <>
      <div className="rounded-xl bg-current/5 p-3">
        <h2 className="text-lg font-semibold">{intake
          ? `Intake · ${count} ${count === 1 ? "check" : "checks"} open`
          : "Intake checks unavailable"}</h2>
        <p className="text-sm">{intake && `${intake.passed} of ${intake.total} passed · `}{daysLabel}{days !== null && " in stage"}</p>
      </div>
      {intake && <CheckList area="intake" href={base + "intake"} rows={intake.waiting} />}
      <p className="text-sm">Overdue checks {overview.overdue ?? "unavailable"}</p>
      {!!scoping?.waiting.length && <CheckList area="scoping" href={base + "scoping"} rows={scoping.waiting} />}
      {!!nextQuestions?.length && questionList}
      {owners}
      <Disclosure summary={<span className="text-base font-semibold">Scoping and questions</span>}>
        <div className="space-y-3 text-base">
          <div className="grid gap-3 md:grid-cols-3">{figures}</div>
          {!nextQuestions?.length && questionList}
          {progressSection}
        </div>
      </Disclosure>
    </>;
  }

  return <>
    <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
      {figures}
    </div>
    <div className="grid gap-3 md:grid-cols-2">
      {questionList}
      <div className="grid min-w-0 content-start gap-3">
        {progressSection}
        {owners}
      </div>
    </div>
    <section className="space-y-3 rounded-lg border border-current/20 p-4">
      <h2 className="text-xl font-semibold">Waiting on</h2>
      {overview.overdue !== 0 && <p>Overdue checks {overview.overdue ?? "unavailable"}</p>}
      {intake && scoping && !intake.waiting.length && !scoping.waiting.length && <p>All checks passed.</p>}
      {(["intake", "scoping"] as const).map(area => {
        const section = overview[area];
        if (!section) return <p key={area}>{areas[area]} checks unavailable</p>;
        if (!section.waiting.length) return null;
        return <div key={area}>
          <h3 className="font-semibold">{areas[area]}</h3>
          <ul className="divide-y divide-current/15">
            {section.waiting.map(({ id, role, text, name }) => <li key={id}>
              <a href={base + area + "#action-" + id} className="group flex flex-wrap justify-between gap-x-3 py-2 hover:bg-current/5">
                <span className="underline-offset-4 group-hover:underline group-focus:underline">{text}</span>
                <span className="flex flex-wrap items-center gap-2">
                  {name && <span className="text-sm">{name}</span>}
                  <StatusPill tone="todo">{role}</StatusPill>
                </span>
              </a>
            </li>)}
          </ul>
        </div>;
      })}
    </section>
  </>;
}

function CheckList({ area, href, rows }: {
  area: keyof typeof areas;
  href: string;
  rows: NonNullable<Data["overview"]["intake"]>["waiting"];
}) {
  const title = area === "intake" ? "Open checks" : "Scoping checks";
  return <section aria-label={title}>
    <div className="flex items-baseline justify-between">
      <h2 className="text-lg font-semibold">{title}</h2>
      <a className="text-sm underline underline-offset-4" href={href}>{areas[area]}</a>
    </div>
    {!rows.length ? <p>All Intake checks passed.</p> :
      <ul className="divide-y divide-current/15 border-b border-current/15">
        {rows.map(({ id, text, role, name }) => <li key={id} className="py-2.5">
          <a href={href + "#action-" + id} className="flex items-center justify-between gap-3 font-semibold hover:underline">
            {text}<span aria-hidden="true">→</span>
          </a>
          <div className="text-sm">{role} · {name ?? "No verified name"}</div>
        </li>)}
      </ul>}
  </section>;
}

type Part = [label: string, count: number, color: string];

function SplitBar({ name, parts }: { name: string; parts: Part[] }) {
  return <>
    <div role="img" aria-label={name + ": " + parts.map(([label, count]) => label + " " + count).join(", ")}
      className="mt-1 flex h-2 overflow-hidden rounded-full">
      {parts.map(([label, count, color]) => <span key={label} className={color} style={{ flex: count }} />)}
    </div>
    <div className="mt-2 flex flex-wrap gap-x-4 text-sm">
      {parts.map(([label, count, color]) => <span key={label} className="flex items-center gap-1">
        <span className={"size-2 rounded-full " + color} />{label} {count}
      </span>)}
    </div>
  </>;
}
