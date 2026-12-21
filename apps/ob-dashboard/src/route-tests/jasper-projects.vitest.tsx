// Route component tests (happy-dom). Named *.vitest.tsx so repo-root `bun test` skips them; `vitest run` includes them.
// @vitest-environment happy-dom
// The Projects home: the counts line, one column per stage with its full count, cards, the empty text,
// the partial line and the signed-out case.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectsHome } from "../server/jasper/projects.ts";

vi.mock("../server/jasper/projects.ts", () => ({ getProjectsHome: vi.fn(async () => null) }));

import { Route } from "../routes/projects/index.tsx";

const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Page.preload?.();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const names = ["Intake", "Current process", "Scoping", "Scoped gate", "Steering", "Build and accept", "Live and review"];
const DATA: ProjectsHome = {
  counts: { initiatives: 13, active: 14, paused: 2, closed: 1 },
  stages: names.map((name, n) => ({ stage: n + 1, name, count: 0, cards: [], showing: "" })),
};
DATA.stages[0] = { ...DATA.stages[0]!, count: 1, cards: [{ id: "PRJ-1/R1", business: "Jasper", title: "Initiative 1" }] };
DATA.stages[2] = {
  ...DATA.stages[2]!, count: 7, showing: "showing 5 of 7",
  cards: [1, 2, 3, 4, 5].map((n) => ({ id: `PRJ-${n + 10}/R1`, business: "Sales", title: `Initiative ${n + 10}` })),
};

function show(data: ProjectsHome | null) {
  vi.spyOn(Route, "useLoaderData").mockReturnValue(data as never);
  return render(<Page />);
}

describe("Projects home", () => {
  it("shows the counts line from the register counts", () => {
    const { container } = show(DATA);
    expect(container.querySelector("[data-counts]")!.textContent)
      .toBe("13 initiatives · 14 active releases · 2 paused · 1 closed");
  });

  it("shows one column per stage in order, with its title and full count", () => {
    show(DATA);
    const headings = screen.getAllByRole("heading").slice(1).map((h) => h.textContent);
    expect(screen.getAllByRole("heading")[0]!.textContent).toBe("Projects");
    names.forEach((name, n) => expect(headings[n]).toContain(`${n + 1}. ${name}`));
    expect(headings).toHaveLength(7);
    expect(headings[2]).toContain("7");
  });

  it("shows each card's business, id and title, linked to its intake page", () => {
    show(DATA);
    const link = screen.getByRole("link", { name: /PRJ-1\/R1/ });
    expect(link.textContent).toContain("Jasper");
    expect(link.textContent).toContain("Initiative 1");
    expect(link.getAttribute("href")).toBe("/projects/releases/PRJ-1/R1/intake");
  });

  it("shows the empty text in an empty column and the partial line on a cut column", () => {
    show(DATA);
    expect(screen.getAllByText("No releases")).toHaveLength(5);
    const line = screen.getByText("showing 5 of 7");
    expect(line.closest("li")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });

  it("uses no 12px text", () => {
    const { container } = show(DATA);
    expect(container.querySelectorAll(".text-xs")).toHaveLength(0);
  });

  it("says the page is not available without a session", () => {
    show(null);
    expect(screen.getByText("This page is not available to you.")).toBeTruthy();
  });
});
