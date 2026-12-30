import { AppShellAccount, Button, Caption, Cluster, Pill, SegmentedControl, Stack } from "@slashsuite/ui-react";
import { switchDestination } from "../../lib/use-test-workspace.ts";
import { roleLine } from "../../lib/jasper-roles.ts";

const pages = [
  ["All projects", ""], ["My work", "/my-work"], ["Steering", "/steering"], ["New request", "/requests/new"],
] as const;

type Props = {
  path: string;
  test: boolean;
  person: { name: string; email: string; staff: Parameters<typeof roleLine>[0] };
};

export function projectLinks({ path, test, person }: Omit<Props, "person"> & { person?: Props["person"] }) {
  const base = test && person?.staff ? "/projects/test" : "/projects";
  const current = path.replace(/\/$/, "");
  return pages.map(([label, route]) => ({
    label, href: base + route,
    selected: current === base + route || (route === "" && current.startsWith("/projects/releases/")),
  }));
}

export function WorkspaceSwitch({ path, test, person, search }: Props & { search: string }) {
  if (!person.staff) return null;
  const current = test ? "Test" : "Live";
  return (
    <SegmentedControl size={{ base: "md", md: "sm" }} label="Workspace" value={current}
      items={["Live", "Test"].map(value => {
        const activeTest = test && value === "Test";
        return { value, label: <span className="inline-flex min-h-7 items-center md:min-h-0"
          data-test-workspace={activeTest ? "" : undefined}>{activeTest ? "TEST" : value}</span> };
      })}
      onChange={value => {
        if (value !== current) window.location.assign(switchDestination(path, search, test));
      }} />
  );
}

type AccountProps = {
  person: Props["person"] | null | undefined;
  retry?: (() => void) | undefined;
};

export function MobileAccount({ person, retry }: AccountProps) {
  if (person) return <Pill icon="check">Signed in</Pill>;
  if (retry) return (
    <Cluster gap="xs">
      <Pill tone="warn" icon="alert">Account check failed</Pill>
      <Button onClick={retry}>Retry</Button>
    </Cluster>
  );
  if (person === null) return (
    <Cluster gap="xs">
      <Caption>Signed out</Caption>
      <Button variant="outline" href="/projects/sign-in">Sign in</Button>
    </Cluster>
  );
  return <Caption>Checking account…</Caption>;
}

export function ProjectAccount({ person, settings, retry }: AccountProps & {
  settings: { label: string; items: { label: string; href: string; selected: boolean }[] };
}) {
  if (person) return (
    <AppShellAccount
      name={person.name}
      nameProps={{ "data-account-name": "" }}
      identity={person.email}
      roles={[roleLine(person.staff)]}
      settings={settings}
      action={
        <form method="post" action="/projects/auth/sign-out">
          <Button variant="ghost" type="submit">Sign out</Button>
        </form>
      }
    />
  );
  if (retry) return (
    <AppShellAccount status="Lookup failed · Retry" settings={settings}
      action={
        <Stack gap="xs">
          <Caption>We couldn’t check your account.</Caption>
          <Button onClick={retry}>Retry</Button>
        </Stack>
      } />
  );
  if (person === null) return (
    <AppShellAccount status="Signed out · Sign in" settings={settings}
      action={
        <Stack gap="xs">
          <Caption>Sign in to access Projects.</Caption>
          <Button href="/projects/sign-in">Sign in</Button>
        </Stack>
      } />
  );
  return <AppShellAccount status="Checking account" settings={settings} action={<span role="status">Checking account…</span>} />;
}
