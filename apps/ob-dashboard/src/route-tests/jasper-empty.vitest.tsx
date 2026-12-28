// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Steering } from "../routes/projects/steering.tsx";

vi.mock("../server/jasper/steering.ts", () => ({}));
afterEach(cleanup);

it("keeps Test navigation and visible previews when another read fails", () => {
  const data = { workspace: "test" as const, total: 0, showing: "showing 0 of 0", rows: [],
    preview: { unavailable: true, links: [{ id: "example/R1", title: "Stock" }] } };
  const { rerender } = render(<Steering data={data} />);
  expect(screen.queryByText("showing 0 of 0")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Decision" })).toBeNull();
  screen.getByText("Some previews are unavailable.");
  expect(screen.getByRole("link", { name: /Stock/ }).getAttribute("href")).toBe("/projects/releases/example/R1");
  expect(screen.getByRole("link", { name: "Back to Projects" }).getAttribute("href")).toBe("/projects/test");
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<Steering data={null} />);
  screen.getByText("Steering unavailable.");
  expect(screen.queryByRole("link")).toBeNull();
});

vi.mock("../server/jasper/gate.ts", () => ({}));
it("removes readiness and its link when the release pauses or visibility is lost", async () => {
  const { Route } = await import("../routes/projects/releases.$initiative.$release.gate.tsx");
  const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
  await Page.preload?.();
  const early = { kind: "early", id: "example/R1", workspace: "live", stage: 3, state: "active", stageName: "Scoping",
    checks: [{ label: "Questions", pass: true, recorded: true, empty: true },
      { label: "Scope", pass: true, recorded: true, empty: false }, { label: "Evidence", empty: false, pass: false, recorded: false },
      { label: "Cost", empty: false, pass: false, recorded: true }] } as const;
  const loader = vi.spyOn(Route, "useLoaderData").mockReturnValue({ ...early, checks: [...early.checks] });
  try {
    const { rerender } = render(<Page />);
    screen.getByRole("heading", { name: "2 of 4 checks pass" });
    expect(screen.getByText("None recorded").dataset.status).toBe("ok");
    screen.getByText("No questions or risks are recorded.");
    expect(screen.getByText("Pass").dataset.status).toBe("ok");
    expect(screen.getByText("Not recorded").dataset.status).toBe("todo");
    expect(screen.getByText("Pending").dataset.status).toBe("wait");
    expect(screen.getByRole("link").getAttribute("href")).toBe("/projects/releases/example/R1/scoping");
    expect(screen.queryByRole("button")).toBeNull();
    loader.mockReturnValue({ ...early, stage: 1, stageName: "Intake", state: "paused", checks: null });
    rerender(<Page />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/projects/releases/example/R1");
    expect(screen.queryByText("Evidence")).toBeNull();
    loader.mockReturnValue(null);
    rerender(<Page />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/It is at stage/)).toBeNull();
  } finally {
    loader.mockRestore();
  }
});
