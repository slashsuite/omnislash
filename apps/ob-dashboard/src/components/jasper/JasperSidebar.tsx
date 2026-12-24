import { Button } from "@slashsuite/ui-react";
import { roleLine } from "../../lib/jasper-roles.ts";

const pages = [
  ["Projects", ""], ["My work", "/my-work"], ["Steering", "/steering"], ["New request", "/requests/new"],
] as const;

export type Props = {
  path: string;
  test: boolean;
  person: { name: string; email: string; staff: Parameters<typeof roleLine>[0] };
};

export function projectLinks({ path, test, person }: Props) {
  const base = test && person.staff ? "/projects/test" : "/projects";
  const current = path.replace(/\/$/, "");
  return pages.map(([label, route]) => ({
    label, href: base + route,
    selected: current === base + route || (route === "" && current.startsWith("/projects/releases/")),
  }));
}

export function WorkspaceSwitch({ path, test, person }: Props) {
  const workspace = test ? "/projects/test" : "/projects";
  const suffix = pages.find(([, route]) => path.replace(/\/$/, "") === workspace + route)?.[1] ?? "";
  return (
    <nav aria-label="Workspace" className="flex gap-4 text-blue-300 [&_a[aria-current]]:underline">
      <a href={`/projects${suffix}`} aria-current={!test ? "true" : undefined}>Live</a>
      {person.staff && <a href={`/projects/test${suffix}`} aria-current={test ? "true" : undefined}>Test</a>}
    </nav>
  );
}

export function ProjectAccount({ person }: Pick<Props, "person">) {
  return (
    <div className="space-y-2 text-sm border-t border-slate-300 pt-4 wrap-anywhere">
      <p>{`Signed in as ${person.name} (${person.email})`}</p>
      <p>{roleLine(person.staff)}</p>
      <form method="post" action="/projects/auth/sign-out">
        <Button variant="outline" type="submit" size="sm">Sign out</Button>
      </form>
    </div>
  );
}
