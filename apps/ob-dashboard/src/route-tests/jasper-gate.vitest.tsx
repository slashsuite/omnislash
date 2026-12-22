// @vitest-environment happy-dom
import { NOT_RECORDED } from "../../../cli/src/release-facts.ts";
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
  screen.getByRole("heading", { name: "Signatures" });
  expect(screen.getAllByText("Not signed")).toHaveLength(2);
  screen.getByText("Signing is off until the signing key is set.");
  expect(screen.queryByRole("button", { name: /^Sign / })).toBeNull();
  expect(screen.getByText("Pass").dataset.status).toBe("ok");
  expect(screen.getByText("Gaps").dataset.status).toBe("hot");
  expect(screen.getByText("Not recorded").dataset.status).toBe("todo");
});

it.each([3, 4])("displays %i recorded gaps on the gate", count => {
  const gaps = [...Array.from({ length: count }, (_, i) => "Missing " + i), NOT_RECORDED];
  const check = { id: "check-1", label: "Questions", pass: false, gaps };
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "gate", atGate: true, release: { id: "Example/R1" }, groups: [], popia: [],
    snapshot: { n: 1, frozen_at: "2026-12-21", frozen_by: "Manager" },
    checks: [{ ...check, state: "gaps" }],
  } as never);
  render(<Page />);
  expect(screen.queryByText(NOT_RECORDED)).toBeNull();
  expect(screen.queryByText("4 gaps") !== null).toBe(count === 4);
  for (const gap of gaps.slice(0, count)) {
    expect(screen.getByText(gap).closest("details")?.open).toBe(count > 3 ? false : undefined);
  }
});
