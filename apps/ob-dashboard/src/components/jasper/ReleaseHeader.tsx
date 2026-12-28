import { Breadcrumbs, LinkProvider, Tabs } from "@slashsuite/ui-react";
import type { getReleaseHeader } from "../../server/jasper/release-header.ts";

type Header = Extract<Awaited<ReturnType<typeof getReleaseHeader>>, { kind: "ok" }>;

const RELEASE_TABS = [
  { value: "", label: "Overview" },
  { value: "intake", label: "Intake" },
  { value: "current-process", label: "Current process" },
  { value: "scoping", label: "Scoping" },
  { value: "gate", label: "Scoped gate" },
  { value: "activity", label: "Activity" },
];

export function ReleaseHeader({ header, current }: { header: Header; current: string }) {
  const { workspace, initiative, release, stage, stageName, requester, sponsor, version, state } = header;
  const base = `/projects/releases/${initiative}/${release}`;
  return (
    <header className="space-y-3">
      <Breadcrumbs items={[
        { label: "Projects", href: workspace === "test" ? "/projects/test" : "/projects" },
        initiative, release, current === "popia" ? "POPIA" : RELEASE_TABS.find(tab => tab.value === current)?.label,
      ]} />
      <h1 className="text-3xl font-semibold">{header.title}</h1>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <strong>{`Stage ${stage} of 7: ${stageName}`}</strong>
        <span>{header.business}</span>
        {requester !== null && <span>Requested by {requester}</span>}
        <span>{sponsor ? `Sponsor ${sponsor}` : "No sponsor yet"}</span>
        {!header.hasStakeholders && <span>No stakeholders yet</span>}
        <span>Release {release}</span>
        {version !== null && <span>Version {version}</span>}
        {state !== "active" && <span>{state === "paused" ? "Paused" : "Closed"}</span>}
      </div>
      <div className="max-sm:[&_nav]:grid max-sm:[&_nav]:grid-cols-3 max-sm:[&_nav]:gap-x-3 max-sm:[&_nav]:whitespace-normal max-sm:[&_nav>a]:text-center">
        {/* Router prefix matching also marks Overview current on every child page. */}
        <LinkProvider link={props => <a {...props} />}>
          <Tabs label="Release pages" value={current}
            items={RELEASE_TABS.map(tab => ({ ...tab, href: tab.value ? `${base}/${tab.value}` : base }))} />
        </LinkProvider>
      </div>
    </header>
  );
}
