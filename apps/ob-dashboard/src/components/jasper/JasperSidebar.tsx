import { Button, Caption, LinkProvider, Tabs } from "@slashsuite/ui-react";
import { roleLine } from "../../lib/jasper-roles.ts";

const pages = [
  ["Home", ""], ["Projects", "/projects"], ["Steering", "/steering"], ["New request", "/requests/new"],
] as const;

type Props = {
  path: string;
  test: boolean;
  person: { name: string; email: string; staff: Parameters<typeof roleLine>[0] };
};

export function JasperSidebar({ path, test, person }: Props) {
  const workspace = test ? "/jasper/test" : "/jasper";
  const base = person.staff ? workspace : "/jasper";
  const current = path.replace(/\/$/, "");
  const suffix = pages.find(([, route]) => current === workspace + route)?.[1] ?? "";
  const items = pages.map(([label, route]) => ({
    label, href: base + route,
    selected: current === base + route || (route === "/projects" && current.startsWith("/jasper/releases/")),
  }));

  return <div className="space-y-6">
    {/* Router prefix matching also marks Home on every child, masking the folded menu label. */}
    <LinkProvider link={props => <a {...props} />}>
      <Tabs label="Jasper" orientation="vertical" size="sm" items={items} />
    </LinkProvider>
    <div className="space-y-2">
      <Caption>Workspace</Caption>
      <nav aria-label="Workspace" className="flex gap-4 text-blue-300 [&_a[aria-current]]:underline">
        <a href={`/jasper${suffix}`} aria-current={!test ? "true" : undefined}>Live</a>
        {person.staff && <a href={`/jasper/test${suffix}`} aria-current={test ? "true" : undefined}>Test</a>}
      </nav>
    </div>
    <div className="space-y-2 border-t border-slate-300 pt-4 wrap-anywhere">
      <Caption>{`Signed in as ${person.name} (${person.email})`}</Caption>
      <Caption>{roleLine(person.staff)}</Caption>
      <form method="post" action="/jasper/auth/sign-out">
        <Button type="submit" size="sm">Sign out</Button>
      </form>
    </div>
  </div>;
}
