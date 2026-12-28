// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MyWork } from "../components/jasper/MyWork.tsx";

import { load } from "../routes/projects/my-work.tsx";
import { getMyWork } from "../server/jasper/my-work.ts";
import { getProjectsHome } from "../server/jasper/projects.ts";

vi.mock("../server/jasper/my-work.ts", () => ({ getMyWork: vi.fn() }));
vi.mock("../server/jasper/projects.ts", () => ({ getProjectsHome: vi.fn(), getProjectActions: async () => ({}) }));

afterEach(cleanup);

it("explains the threshold and shows a confirmed empty queue", () => {
  render(<MyWork base="/projects" data={{ owned: 3, near: 2, open: 0, tasks: [] }} />);
  expect(screen.getAllByRole("definition").map(el => el.textContent)).toEqual(["3", "0", "2"]);
  screen.getByText(/zero or one failed freeze check/);
  screen.getByText(/No open checks/);
});

it("retains successful actions and hides incomplete totals", () => {
  render(<MyWork base="/projects" data={{ owned: 1, near: null, open: null, tasks: [
    { id: "TEST-1/R1", title: "Orders", role: "PM", text: "Add acceptance criteria.", area: "scoping", check: "check-3" },
  ] }} />);
  screen.getByRole("alert");
  expect(screen.getAllByRole("definition").map(el => el.textContent)).toEqual(["1", "—", "—"]);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/projects/releases/TEST-1/R1/scoping");
  expect(screen.queryByText(/No open checks/)).toBeNull();
});

it("shows no totals on denial", () => {
  render(<MyWork base="/projects" data={null} />);
  screen.getByText(/not available/);
  expect(screen.queryByRole("definition")).toBeNull();
});

it("groups interleaved checks in release order and retains every destination", () => {
  const task = { id: "TEST-1/R1", title: "Orders", role: "PM", text: "Add criteria", area: "scoping", check: "criteria" } as const;
  render(<MyWork base="/projects" data={{ owned: 2, near: 0, open: 3, tasks: [
    task, { ...task, id: "TEST-2/R1", title: "Returns", text: "Review criteria" },
    { ...task, area: "intake", text: "Add sponsor", check: "sponsor" },
  ] }} />);
  expect(screen.getAllByRole("heading", { level: 3 }).map(el => el.textContent)).toEqual(["Orders", "Returns"]);
  screen.getByText("TEST-1/R1 · 2 checks");
  expect(screen.getAllByRole("link").map(el => [el.textContent, el.getAttribute("href")])).toEqual([
    ["Add criteria", "/projects/releases/TEST-1/R1/scoping"],
    ["Add sponsor", "/projects/releases/TEST-1/R1/intake"],
    ["Review criteria", "/projects/releases/TEST-2/R1/scoping"],
  ]);
});

it("directs people without releases or open checks to their workspace", () => {
  render(<MyWork base="/projects/test" data={{ owned: 0, near: 0, open: 0, tasks: [] }} />);
  screen.getByRole("heading", { name: "No open checks assigned to you." });
  screen.getByText(/Intake or Scoping check shows here when it waits on a role that you hold/);
  expect(screen.getByRole("link", { name: "Open Projects" }).getAttribute("href")).toBe("/projects/test");
  expect(screen.queryByRole("definition")).toBeNull();
});

const empty = { owned: 0, near: 0, open: 0, tasks: [] };
it.each([12, 2])("links to a new request and previews up to ten of %i releases", count => {
  const home = {
    list: Array.from({ length: count }, (_, i) => ({
      id: `TEST-${i + 1}/R1`, title: "Delivery", business: "Sales", stage: 1, days: 1,
    })),
    stages: [{ stage: 1, name: "Intake", count, cards: [], showing: "" }],
    counts: { initiatives: count, active: count, paused: 0, closed: 0 },
  };
  render(<MyWork base="/projects/test" data={empty} home={home} />);
  expect(screen.getByRole("link", { name: "New request" }).getAttribute("href")).toBe("/projects/test/requests/new");
  expect(screen.getAllByRole("link", { name: "Delivery" })).toHaveLength(Math.min(count, 10));
  expect(screen.queryByText(/to see all 12\./) !== null).toBe(count > 10);
});

it("loads projects only for an authorized, confirmed empty queue", async () => {
  for (const data of [null, { ...empty, open: null }, { ...empty, owned: 1 }, { ...empty, open: 1 }]) {
    vi.mocked(getMyWork).mockResolvedValueOnce(data);
    expect(await load("live")).toEqual({ data, home: null });
  }
  expect(getProjectsHome).not.toHaveBeenCalled();
  vi.mocked(getMyWork).mockResolvedValueOnce(empty);
  await load("test");
  expect(getProjectsHome).toHaveBeenCalledWith({ data: "test" });
});
