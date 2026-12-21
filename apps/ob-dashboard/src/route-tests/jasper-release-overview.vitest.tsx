// @vitest-environment happy-dom
import type { ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ReleaseOverview } from "../components/jasper/ReleaseOverview.tsx";

afterEach(cleanup);
const base = "/projects/releases/TEST-1/R1";
const release: ComponentProps<typeof ReleaseOverview>["data"] = {
  kind: "ok", workspace: "test", initiative: "TEST-1", release: "R1", stage: 1, state: "active",
  stageName: "Intake", title: "Stock", business: "Sales", requester: null, sponsor: null, version: null,
  overview: {
    days: 1, questions: 2, scope: { in: 12, out: 4 },
    intake: { passed: 4, total: 5, waiting: [{ id: "sponsor", role: "CEO", name: null, text: "Assign a sponsor." }] },
    scoping: { passed: 12, total: 13, waiting: [{ id: "cost", role: "Architect", name: "Sam Lee", text: "Record the cost estimate." }] },
  },
};
const overview = release.overview;
const href = (name: RegExp) => screen.getByRole("link", { name }).getAttribute("href");

it("routes stage and next to the supported read page and respects inactive states", () => {
  const { rerender } = render(<ReleaseOverview data={release} />);
  for (const [stage, path, next] of [
    [1, "/intake", "Assign a sponsor."], [2, "/current-process", "Open Current process"],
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

it("links counts and every failed check to its own area with verified name or role", () => {
  render(<ReleaseOverview data={release} />);
  expect(href(/^Stage 1 · Intake · 1 day$/)).toBe(base + "/intake");
  expect(href(/^Sponsor review 4\/5/)).toBe(base + "/intake");
  for (const name of [/^Freeze readiness 12\/13/, /^Open questions 2/, /^Scope 12 in · 4 out/])
    expect(href(name)).toBe(base + "/scoping");
  expect(href(/^Assign a sponsor\. CEO$/)).toBe(base + "/intake#action-sponsor");
  expect(href(/^Record the cost estimate\. Sam Lee \(Architect\)$/)).toBe(base + "/scoping#action-cost");
});

it("distinguishes passing checks from unavailable facts", () => {
  const passed = { passed: 1, total: 1, waiting: [] };
  const all = { ...overview, intake: passed, scoping: passed };
  const { rerender } = render(<ReleaseOverview data={{ ...release, overview: all }} />);
  expect(href(/^Next step Open Intake/)).toBe(base + "/intake");
  expect(screen.getByText("All checks passed.")).toBeTruthy();
  rerender(<ReleaseOverview data={{ ...release, stage: 3, overview: all }} />);
  expect(href(/^Next step Open Scoping/)).toBe(base + "/scoping");
  rerender(<ReleaseOverview data={{ ...release, overview: {
    days: null, scope: null, questions: null, intake: null, scoping: null,
  } }} />);
  expect(screen.queryByText("All checks passed.")).toBeNull();
  expect(screen.getAllByText("Unavailable")).toHaveLength(5);
  expect(screen.getByText(/Days unknown/)).toBeTruthy();
});
