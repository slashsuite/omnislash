// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(cleanup);

const view: ScopingView = {
  header: { initiative: "Pilot", title: "Intake", business: "Example", release: "R1", stage: 3, stageName: "Scoping", state: "active" },
  scope: [], scopeCounts: { total: 0, in: 0, out: 0 }, requirements: [], criteria: [], popia: [], coverage: "draft", checks: [],
  questions: [
    { key: "Q10", title: "Choose reviewer", owner: "Sam", blocking: true, open: false, due: "2027-01-10" },
    { key: "Q2", title: "Confirm pilot", owner: "Lee", blocking: true, open: true, due: "2027-02-10" },
    { key: "Q1", title: "Confirm venue", owner: "Lee", blocking: false, open: true, due: "2027-01-10" },
    { key: "Q3", title: "Confirm date", owner: "Lee", blocking: true, open: false, due: "2027-01-10" },
  ],
  decisions: [], signoffs: [], risks: [
    { key: "R2", title: "Supply", blocking: true, open: true },
    { key: "R1", title: "Staffing", owner: "Sam", blocking: true, open: true, due: "2027-01-10" },
  ],
};

function release() {
  render(<ScopingPage section="work" view={view} />);
  return within(screen.getByRole("region", { name: "Release work" }));
}

it("prioritises open blockers then switches to chronological groups with key ties and undated last", () => {
  const work = release();
  const keys = () => work.getAllByRole("listitem").map(row => within(row).getByText(/^[QR]\d+$/).textContent);
  expect(keys()).toEqual(["R1", "Q2", "R2", "Q1", "Q3", "Q10"]);
  expect(work.getByRole("status").textContent).toBe("6 of 6 items · 4 open");
  within(work.getByRole("list")).getByText("Unassigned");
  fireEvent.click(work.getByRole("button", { name: "Timeline" }));
  expect(work.getAllByRole("heading", { level: 3 }).map(h => h.textContent)).toEqual(["2027-01-10", "2027-02-10", "Undated"]);
  expect(keys()).toEqual(["Q1", "Q3", "Q10", "R1", "Q2", "R2"]);
});

it("combines filters across views and distinguishes no matches from an empty release", () => {
  const work = release();
  fireEvent.change(work.getByLabelText("Work owner"), { target: { value: "owner:Lee" } });
  expect(work.getAllByRole("listitem")).toHaveLength(3);
  fireEvent.change(work.getByLabelText("Work status"), { target: { value: "closed" } });
  fireEvent.change(work.getByRole("searchbox"), { target: { value: " CONFIRM " } });
  fireEvent.click(work.getByRole("button", { name: "Timeline" }));
  expect(work.getByRole("listitem").textContent).toContain("Confirm date");
  expect(work.getByRole("status").textContent).toBe("1 of 6 items · 0 open");
  fireEvent.change(work.getByRole("searchbox"), { target: { value: "q2" } });
  work.getByText("No matching work.");
  expect(work.queryByRole("heading", { level: 3 })).toBeNull();
  fireEvent.change(work.getByLabelText("Work status"), { target: { value: "open" } });
  fireEvent.click(work.getByRole("button", { name: "Tasks" }));
  expect(work.getByRole("listitem").textContent).toContain("Confirm pilot");
});

it("shows the empty release without filters", () => {
  render(<ScopingPage section="work" view={{ ...view, questions: [], risks: [] }} />);
  screen.getByText("No questions or risks for this release.");
  expect(screen.queryByLabelText("Search work")).toBeNull();
});
