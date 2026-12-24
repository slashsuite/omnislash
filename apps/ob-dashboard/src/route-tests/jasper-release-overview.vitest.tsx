// @vitest-environment happy-dom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ReleaseOverview } from "../components/jasper/ReleaseOverview.tsx";

afterEach(cleanup);
const base = "/projects/releases/TEST-1/R1";
const release: ComponentProps<typeof ReleaseOverview>["data"] = {
  kind: "ok", workspace: "test", initiative: "TEST-1", release: "R1", stage: 1, state: "active",
  stageName: "Intake", title: "Stock", business: "Sales", requester: null, sponsor: null, hasStakeholders: false, version: null,
  overview: {
    days: 1, questions: 2, blocking: 1, scope: { in: 12, out: 4, total: 20 }, questionTotal: 3,
    questionOwners: [
      { owner: "Sam", open: 1, blocking: 1, overdue: 1 },
      { owner: null, open: 1, blocking: 0, overdue: 0 },
    ],
    nextQuestions: [
      { key: "Q2", title: "Which warehouse?", blocking: true, owner: "Sam", due: "2026-01-02", overdue: true },
      { key: "Q3", title: "Which shift?", blocking: false, owner: null, due: null, overdue: false },
    ],
    intake: { passed: 3, total: 4, waiting: [{ id: "budget", role: "PM", name: null, text: "Record the discovery budget." }] },
    scoping: { passed: 12, total: 13, waiting: [{ id: "cost", role: "Architect", name: "Sam Lee", text: "Record the cost estimate." }] },
  },
};
const overview = release.overview;
const href = (name: RegExp) => screen.getByRole("link", { name }).getAttribute("href");

it("routes stage and next to the supported read page and respects inactive states", () => {
  const { rerender } = render(<ReleaseOverview data={release} />);
  for (const [stage, path, next] of [
    [2, "/current-process", "Open Current process"],
    [3, "/scoping", "Record the cost estimate."], [4, "/gate", "Open Scoped gate"],
    [5, "/projects/test/steering", "Open Steering"], [6, "/gate", "Open Scoped gate"], [7, "/gate", "Open Scoped gate"],
  ] as const) {
    rerender(<ReleaseOverview data={{ ...release, stage }} />);
    const target = stage === 5 ? path : base + path;
    expect(href(/^Stage /)).toBe(target);
    expect(href(new RegExp("^Next step " + next))).toBe(target);
  }
  rerender(<ReleaseOverview data={{ ...release, stage: 5, workspace: "live", initiative: "PRJ-1" }} />);
  expect(href(/^Next step/)).toBe("/projects/steering");
  for (const state of ["paused", "closed"] as const) {
    rerender(<ReleaseOverview data={{ ...release, state }} />);
    expect(href(new RegExp("^Next step " + state + "$", "i"))).toBe(base + "/intake");
  }
});

it("keeps actions, owners, questions and overdue checks ahead of collapsed figures", () => {
  const intake: typeof overview.intake = { passed: 2, total: 4, waiting: [
    ...overview.intake!.waiting, { id: "overlap", role: "PM", text: "Review overlap.", name: "Jo" },
  ] };
  render(<ReleaseOverview data={{ ...release, overview: { ...overview, intake, overdue: 1 } }} />);
  screen.getByText("Intake · 2 checks open");
  screen.getByText("2 of 4 passed · 1 day in stage");
  const fold = screen.getByRole("button", { name: "Scoping and questions", expanded: false });
  const checks = within(screen.getByRole("region", { name: "Open checks" }));
  const [budget, overlap] = checks.getAllByRole("listitem");
  within(budget!).getByText("PM · No verified name");
  within(overlap!).getByText("PM · Jo");
  expect(href(/^Record the discovery budget/)).toBe(base + "/intake#action-budget");
  expect(href(/^Review overlap/)).toBe(base + "/intake#action-overlap");
  expect(href(/^Record the cost estimate/)).toBe(base + "/scoping#action-cost");
  screen.getByText("Architect · Sam Lee");
  expect(screen.getAllByRole("paragraph")).toContain(screen.getByText("Overdue checks 1"));
  screen.getByRole("region", { name: "Next questions" });
  screen.getByRole("region", { name: "Open questions by owner" });
  fireEvent.click(fold);
  for (const name of [/^Freeze readiness 12\/13/, /^Open questions 2/, /^Scope 12 in · 4 out/])
    expect(href(name)).toBe(base + "/scoping");
});

it("distinguishes passing checks from unavailable facts", () => {
  const passed = { passed: 1, total: 1, waiting: [] };
  const all = { ...overview, intake: passed, scoping: passed };
  const { rerender } = render(<ReleaseOverview data={{ ...release, overview: all }} />);
  screen.getByText("All Intake checks passed.");
  rerender(<ReleaseOverview data={{ ...release, stage: 3, overview: all }} />);
  screen.getByText("All checks passed.");
  expect(href(/^Next step Open Scoping/)).toBe(base + "/scoping");
  const missing = {
    days: null, scope: null, questions: null, blocking: null, questionTotal: null, nextQuestions: null, questionOwners: [], intake: null, scoping: null,
  };
  rerender(<ReleaseOverview data={{ ...release, stage: 3, overview: missing }} />);
  expect(screen.queryByText("All checks passed.")).toBeNull();
  expect(screen.getAllByText("Unavailable")).toHaveLength(10);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.queryByText("No open questions")).toBeNull();
  rerender(<ReleaseOverview data={{ ...release, overview: missing }} />);
  expect(screen.queryByText("All Intake checks passed.")).toBeNull();
  screen.getByText("Intake checks unavailable");
  expect(screen.getAllByRole("paragraph")).toContain(screen.getByText("Overdue checks unavailable"));
  screen.getByRole("button", { name: "Scoping and questions", expanded: false });
  expect(screen.getByText(/Days unknown/)).toBeTruthy();
});

it("labels progress with the exact counts and links dated and undated questions to this release", () => {
  render(<ReleaseOverview data={{ ...release, stage: 3 }} />);
  screen.getByRole("img", { name: "Question closure: Closed 1, Not blocking 1, Blocking 1" });
  screen.getByText("Overdue");
  const scope = screen.getByRole("img", { name: "Scope decisions: In 12, Out 4, Undecided 4" });
  expect(scope.parentElement?.textContent).toContain("16/20");
  for (const label of ["In 12", "Out 4", "Undecided 4"]) screen.getByText(label);
  for (const [name, done, total] of [
    ["Intake review", 3, 4], ["Freeze readiness", 12, 13],
  ] as const) {
    const bar = screen.getByRole("progressbar", { name });
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuenow")).toBe(String(done));
    expect(bar.getAttribute("aria-valuemax")).toBe(String(total));
    expect(bar.parentElement?.textContent).toContain(done + "/" + total);
  }
  for (const name of [/Q2 Blocking Sam Due 2026-01-02 Overdue Which warehouse/, /^Q3 Which shift/, /View all questions/])
    expect(href(name)).toBe(base + "/scoping?register=questions");
});

it("shows completed progress and omits bars for empty registers", () => {
  const complete = { ...overview, questions: 0, blocking: 0, nextQuestions: [], questionOwners: [], scope: { in: 1, out: 2, total: 3 } };
  const { rerender } = render(<ReleaseOverview data={{ ...release, stage: 3, overview: complete }} />);
  expect(screen.getAllByText("3/3")).toHaveLength(2);
  expect(screen.getByText("No open questions")).toBeTruthy();
  rerender(<ReleaseOverview data={{ ...release, stage: 3, overview: {
    ...complete, questionTotal: 0, scope: { in: 0, out: 0, total: 0 },
  } }} />);
  expect(screen.getAllByText("No items")).toHaveLength(2);
  expect(screen.getAllByRole("progressbar")).toHaveLength(2);
  expect(href(/^Open questions 0/)).toBe(base + "/scoping");
});

it("shows counts by owner until all questions close", () => {
  const { rerender } = render(<ReleaseOverview data={release} />);
  const name = "Open questions by owner";
  const rows = within(screen.getByRole("region", { name })).getAllByRole("listitem");
  expect(rows.map(row => row.textContent)).toEqual(["Sam1 open1 blocking1 overdue", "Unassigned1 open"]);
  const target = base + "/scoping?register=questions&owner=";
  expect(href(/^Sam 1 open/)).toBe(target + "Sam");
  expect(href(/^Unassigned/)).toBe(target + "-");
  const caption = "A question with more than one owner counts once for each owner.";
  expect(screen.queryByText(caption)).toBeNull();
  const questionOwners = [...overview.questionOwners, { owner: "Sales & Support", open: 1, blocking: 0, overdue: 0 }];
  rerender(<ReleaseOverview data={{ ...release, overview: { ...overview, questionOwners } }} />);
  expect(href(/^Sales & Support/)).toBe(target + "Sales%20%26%20Support");
  expect(screen.getByText(caption)).toBeTruthy();
  rerender(<ReleaseOverview data={{ ...release, overview: { ...overview, questions: 0, blocking: 0, nextQuestions: [], questionOwners: [] } }} />);
  expect(screen.queryByRole("region", { name })).toBeNull();
});
