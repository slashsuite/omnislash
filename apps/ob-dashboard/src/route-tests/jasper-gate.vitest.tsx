// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "../routes/projects/releases.$initiative.$release.gate.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useRouter: () => ({}),
}));
vi.mock("../server/jasper/gate.ts", () => ({}));

const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Page.preload?.();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("distinguishes passing gate checks, gaps and missing records", () => {
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    atGate: true, release: { id: "Example/R1" }, groups: [], popia: [],
    snapshot: { n: 1, frozen_at: "2026-12-21", frozen_by: "Manager" },
    checks: ["pass", "gaps", "not_recorded"].map(state => ({ id: state, label: state, state, gaps: [] })),
  } as never);
  render(<Page />);
  expect(screen.getByText("Pass").dataset.status).toBe("ok");
  expect(screen.getByText("Gaps").dataset.status).toBe("hot");
  expect(screen.getByText("Not recorded").dataset.status).toBe("todo");
});
