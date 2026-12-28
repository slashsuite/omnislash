import { Button, Caption, SegmentedControl, Stack, Text } from "@slashsuite/ui-react";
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

export function WorkspaceSwitch({ path, test, person }: Props) {
  const workspace = test ? "/projects/test" : "/projects";
  const suffix = pages.find(([, route]) => path.replace(/\/$/, "") === workspace + route)?.[1] ?? "";
  if (!person.staff) return <a href={`/projects${suffix}`}>Live</a>;
  return (
    <SegmentedControl fill label="Workspace" value={test ? "Test" : "Live"}
      items={["Live", "Test"].map(value => ({ value, label: value }))}
      onChange={value => window.location.assign(`/projects${value === "Test" ? "/test" : ""}${suffix}`)} />
  );
}

export function ProjectAccount({ person }: Pick<Props, "person">) {
  return (
    <Stack gap="xs" align="start">
      <Text strong data-account-name="">{person.name}</Text>
      <Caption tone="muted" breakWords>{person.email}</Caption>
      <Caption tone="muted">{roleLine(person.staff)}</Caption>
      <form method="post" action="/projects/auth/sign-out">
        <Button variant="ghost" type="submit" size="sm">Sign out</Button>
      </form>
    </Stack>
  );
}
