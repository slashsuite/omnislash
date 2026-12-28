// Route component tests (happy-dom). Named *.vitest.tsx so repo-root `bun test` skips them; `vitest run` includes them.
// @vitest-environment happy-dom
// The Projects home: the tiles, one column per stage with its full count, cards, the empty text,
// the partial line and the signed-out case.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectsHome } from "../server/jasper/projects.ts";

const fetchActions = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("../server/jasper/projects.ts", () => ({ getProjectActions: fetchActions, getProjectsHome: vi.fn(async () => null) }));

import { Projects, Route } from "../routes/projects/index.tsx";

const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Page.preload?.();

afterEach(() => {
  cleanup();
  localStorage.clear();
  fetchActions.mockClear();
  vi.restoreAllMocks();
});

const names = ["Intake", "Current process", "Scoping", "Scoped gate", "Steering", "Build and accept", "Live and review"];
const DATA: ProjectsHome = {
  list: Array.from({ length: 14 }, (_, n) => ({
    id: `PRJ-${n+1}/R1`, business: "Sales", title: `Project ${n+1}`, stage: n % 7 + 1, days: n || null,
  })),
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
  it("shows the tiles from the register counts", () => {
    const { container } = show(DATA);
    const tiles = container.querySelector("[data-counts]")!;
    expect(Array.from(tiles.querySelectorAll("dt"), label => [label.textContent, label.nextElementSibling?.textContent]))
      .toEqual([["Initiatives", "13"], ["Active releases", "14"], ["Paused", "2"], ["Closed", "1"]]);
  });

  it("shows one column per stage in order, with its title and full count", () => {
    show(DATA);
    fireEvent.click(screen.getByRole("button", { name: "Board view" }));
    const headings = screen.getAllByRole("heading").slice(1).map((h) => h.textContent);
    expect(screen.getAllByRole("heading")[0]!.textContent).toBe("Projects");
    names.forEach((name, n) => expect(headings[n]).toContain(`${n + 1}. ${name}`));
    expect(headings).toHaveLength(7);
    expect(headings[2]).toContain("7");
  });

  it("shows each card's business, id and title, linked to its overview", () => {
    show(DATA);
    fireEvent.click(screen.getByRole("button", { name: "Board view" }));
    const link = screen.getByRole("link", { name: /PRJ-1\/R1/ });
    expect(link.textContent).toContain("Jasper");
    expect(link.textContent).toContain("Initiative 1");
    expect(link.getAttribute("href")).toBe("/projects/releases/PRJ-1/R1");
  });

  it("shows the empty text in an empty column and the partial line on a cut column", () => {
    show(DATA);
    fireEvent.click(screen.getByRole("button", { name: "Board view" }));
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

it("keeps the title first and routes each next action to its stage in Test", async () => {
  fetchActions.mockResolvedValueOnce({
    "PRJ-1/R1": { role: "Requester", text: "Complete the missing request." },
    "PRJ-2/R1": { role: "PM", name: "Sam Lee", text: "Complete the evidence." },
  });
  render(<Projects base="/projects/test" data={DATA} />);
  expect(screen.getAllByText("Loading…")).toHaveLength(6);
  expect(await screen.findByText("Requester")).toBeTruthy();
  screen.getByRole("cell", { name: "Requester" });
  screen.getByRole("cell", { name: "Sam Lee PM" });
  const links = screen.getAllByRole("link");
  expect(links[0]!.textContent).toBe("Project 1");
  expect(links[1]!.textContent).toBe("Complete the missing request.");
  expect(links[0]!.getAttribute("href")).toBe("/projects/releases/PRJ-1/R1");
  ["intake", "current-process", "scoping", "gate", "steering", "intake", "intake"].forEach((path, i) => {
    expect(links[i * 2 + 1]!.getAttribute("href")).toBe(i === 4 ? "/projects/test/steering" : `/projects/releases/PRJ-${i+1}/R1/${path}`);
  });
});

it("fetches visible actions and keeps stage links after paging back to a failed request", async () => {
  fetchActions.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("offline"));
  show(DATA);
  expect(fetchActions).toHaveBeenCalledWith({ data: { workspace: "live", ids: ["PRJ-1/R1", "PRJ-2/R1", "PRJ-3/R1", "PRJ-8/R1", "PRJ-9/R1", "PRJ-10/R1"] } });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("11–14 of 14")).toBeTruthy();
  expect(screen.queryByText("Project 1")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Previous" })); });
  expect(fetchActions).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(screen.getAllByRole("row")[1]?.textContent).toContain("Waiting on—");
  expect(screen.getAllByRole("link", { name: "Open stage" })[0]!.getAttribute("href")).toBe("/projects/releases/PRJ-1/R1/intake");
});

it("restores Board only in the selected workspace without fetching hidden actions", () => {
  const view = render(<Projects base="/projects" data={DATA} />);
  fireEvent.click(screen.getByRole("button", { name: "Board view" }));
  view.rerender(<Projects base="/projects/test" data={DATA} />);
  expect(screen.getByRole("table")).toBeTruthy();
  fetchActions.mockClear();
  view.rerender(<Projects base="/projects" data={DATA} />);
  expect(screen.getByRole("button", { name: "Board view", pressed: true })).toBeTruthy();
  expect(fetchActions).not.toHaveBeenCalled();
});

it("distinguishes an empty Test workspace from inactive requests", () => {
  const counts = { initiatives: 0, paused: 0, active: 0, closed: 0 };
  const data = { ...DATA, counts, list: [] };
  const view = render(<Projects base="/projects/test" data={data} />);
  expect(screen.getByText("No requests yet")).toBeTruthy();
  screen.getByText(/Test requests stay separate/);
  expect(screen.getByRole("link", { name: "New request" }).getAttribute("href")).toBe("/projects/test/requests/new");
  view.rerender(<Projects base="/projects" data={{ ...data, counts: { ...counts, paused: 1 } }} />);
  expect(screen.getByText("No active requests")).toBeTruthy();
  expect(screen.queryByText(/Test requests stay separate/)).toBeNull();
  expect(screen.getByRole("link", { name: "New request" }).getAttribute("href")).toBe("/projects/requests/new");
});

it("ignores the old request when the same page refreshes", async () => {
  const pending = Promise.withResolvers<object>();
  fetchActions.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    "PRJ-1/R1": { role: "Requester", text: "Complete the missing request." },
  });
  const view = render(<Projects base="/projects" data={DATA} />);
  view.rerender(<Projects base="/projects" data={{ ...DATA }} />);
  expect(await screen.findByText("Complete the missing request.")).toBeTruthy();
  await act(async () => pending.resolve({ "PRJ-1/R1": { role: "PM", text: "Late" } }));
  expect(screen.queryByText("Late")).toBeNull();
  expect(screen.getByText("Complete the missing request.")).toBeTruthy();
});
