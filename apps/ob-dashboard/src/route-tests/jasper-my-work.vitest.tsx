// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MyWork } from "../components/jasper/MyWork.tsx";

afterEach(cleanup);

it("explains the threshold and shows a confirmed empty queue", () => {
  render(<MyWork data={{ owned: 3, near: 2, open: 0, tasks: [] }} />);
  expect(screen.getAllByRole("definition").map(el => el.textContent)).toEqual(["3", "0", "2"]);
  screen.getByText(/zero or one failed freeze check/);
  screen.getByText(/No open checks/);
});

it("retains successful actions and hides incomplete totals", () => {
  render(<MyWork data={{ owned: 1, near: null, open: null, tasks: [
    { id: "TEST-1/R1", title: "Orders", role: "PM", text: "Add acceptance criteria.", area: "scoping", check: "check-3" },
  ] }} />);
  screen.getByRole("alert");
  expect(screen.getAllByRole("definition").map(el => el.textContent)).toEqual(["1", "—", "—"]);
  expect(screen.getByRole("link").getAttribute("href")).toBe("/projects/releases/TEST-1/R1/scoping");
  expect(screen.queryByText(/No open checks/)).toBeNull();
});

it("shows no totals on denial", () => {
  render(<MyWork data={null} />);
  screen.getByText(/not available/);
  expect(screen.queryByRole("definition")).toBeNull();
});
