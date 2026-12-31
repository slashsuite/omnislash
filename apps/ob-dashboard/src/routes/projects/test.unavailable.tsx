import { Button, Stack } from "@slashsuite/ui-react";
import { createFileRoute } from "@tanstack/react-router";
import { unavailablePage } from "../../lib/use-test-workspace.ts";

export const Route = createFileRoute("/projects/test/unavailable")({
  validateSearch: search => ({ page: unavailablePage(search.page)?.key }),
  component: Unavailable,
});

function Unavailable() {
  const page = unavailablePage(Route.useSearch().page);
  return (
    <Stack gap="md">
      <h1 className="text-2xl font-semibold">{page?.label ?? "This page"} is unavailable in Test</h1>
      <p>Only Projects has a Test workspace. Return to Live to use this page.</p>
      <div><Button href={page?.live ?? "/projects"}>Return to Live</Button></div>
    </Stack>
  );
}
