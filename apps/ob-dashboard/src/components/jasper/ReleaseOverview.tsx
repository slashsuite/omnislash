import type { getReleaseOverview } from "../../server/jasper/release-overview.ts";

type Data = Extract<Awaited<ReturnType<typeof getReleaseOverview>>, { kind: "ok" }>;
const areas = { intake: "Intake", scoping: "Scoping" };
const unavailable = "Unavailable";

export function ReleaseOverview({ data }: { data: Data }) {
  const { initiative, release, workspace, stage, state, stageName, overview } = data;
  const { days, intake, scoping, questions, scope } = overview;
  const base = `/projects/releases/${initiative}/${release}/`;
  const steering = workspace === "test" ? "/projects/test/steering" : "/projects/steering";
  const [href, label] = stage === 1 ? [base + "intake", "Intake"]
    : stage === 2 ? [base + "current-process", "Current process"]
    : stage === 3 ? [base + "scoping", "Scoping"]
    : stage === 5 ? [steering, "Steering"] : [base + "gate", "Scoped gate"];
  const current = stage === 1 ? intake : stage === 3 ? scoping : undefined;
  const next = state === "paused" ? "Paused" : state === "closed" ? "Closed"
    : current === null ? unavailable : current?.waiting[0]?.text ?? "Open " + label;
  const score = (section: typeof intake) => section ? `${section.passed}/${section.total}` : unavailable;
  const cards = [
    ["Stage", `${stage} · ${stageName} · ${days === null ? "Days unknown" : days + (days === 1 ? " day" : " days")}`, href],
    ["Sponsor review", score(intake), base + "intake"],
    ["Freeze readiness", score(scoping), base + "scoping"],
    ["Open questions", questions ?? unavailable, base + "scoping"],
    ["Scope", scope ? `${scope.in} in · ${scope.out} out` : unavailable, base + "scoping"],
    ["Next step", next, href],
  ] as const;
  return <>
    <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
      {cards.map(([title, value, url]) => <a key={title} href={url}
        className="rounded-lg border border-current/20 p-4 hover:bg-current/5">
        <span className="block text-sm underline underline-offset-4">{title}</span>
        <strong className="block mt-1">{value}</strong>
      </a>)}
    </div>
    <section className="space-y-3 rounded-lg border border-current/20 p-4">
      <h2 className="text-xl font-semibold">Waiting on</h2>
      {intake && scoping && !intake.waiting.length && !scoping.waiting.length && <p>All checks passed.</p>}
      {(["intake", "scoping"] as const).map(area => {
        const section = overview[area];
        if (!section) return <p key={area}>{areas[area]} checks unavailable</p>;
        if (!section.waiting.length) return null;
        return <div key={area}>
          <h3 className="font-semibold">{areas[area]}</h3>
          <ul className="divide-y divide-current/15">
            {section.waiting.map(({ id, role, text, name }) => <li key={id}>
              <a href={base + area + "#action-" + id} className="flex flex-wrap justify-between gap-x-3 py-2">
                <span className="underline underline-offset-4">{text}</span>
                <span className="text-sm">{name ? `${name} (${role})` : role}</span>
              </a>
            </li>)}
          </ul>
        </div>;
      })}
    </section>
  </>;
}
