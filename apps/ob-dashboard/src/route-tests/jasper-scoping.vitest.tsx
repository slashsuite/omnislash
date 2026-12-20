// Route component tests (happy-dom). Named *.vitest.tsx so the repo-root `bun test` never matches them.
// @vitest-environment happy-dom
// The Scoping page: the freeze button stays closed, each failing check shows its gaps, the coverage draft label
// follows the coverage state, and scope shows its counts.
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(cleanup);

const view = (over: Partial<ScopingView> = {}): ScopingView => ({
  header: { initiative: "PRJ-14", title: "Claims intake", business: "Example", release: "R1", stage: 3, stageName: "Scoping", state: "active" },
  scope: [
    { key: "S1", title: "First area", scopeState: "in" },
    { key: "S2", title: "Second area", scopeState: "out" },
    { key: "S3", title: "Third area", scopeState: null },
  ],
  scopeCounts: { total: 12, in: 1, out: 1, showing: "showing 10 of 12" },
  requirements: [{ key: "F1", title: "First need", priority: "must", scopeKey: "S1", owner: "pm", step: 1 }],
  criteria: [{ key: "AC1", title: "First test", covers: ["F1"] }],
  questions: [{ key: "Q1", title: "Open point", blocking: true, open: true }],
  risks: [],
  popia: [{ key: "POP-1", discovery: true, decision: "cleared" }],
  coverage: "draft",
  checks: Array.from({ length: 13 }, (_, n) => ({ id: "check-" + (n + 1), label: "Check " + (n + 1), pass: false, gaps: ["Gap " + (n + 1)] })),
  ...over,
});

describe("ScopingPage", () => {
  it("keeps the freeze button disabled and counts the passing checks", () => {
    render(<ScopingPage view={view()} />);
    expect((screen.getByRole("button", { name: "Freeze the package" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/^0 of 13 checks pass\./)).toBeTruthy();
  });

  it("shows every gap of each failing check", () => {
    const { container } = render(<ScopingPage view={view()} />);
    for (let n = 1; n <= 13; n++) {
      const item = container.querySelector(`[data-check="check-${n}"]`) as HTMLElement;
      expect(within(item).getByText("Fail")).toBeTruthy();
      expect(within(item).getByText("Gap " + n)).toBeTruthy();
    }
  });

  it("shows the Draft label only while coverage is a draft", () => {
    render(<ScopingPage view={view()} />);
    expect(screen.getByText("Draft")).toBeTruthy();
    cleanup();
    render(<ScopingPage view={view({ coverage: "complete" })} />);
    expect(screen.queryByText("Draft")).toBeNull();
  });

  it("shows the scope counts and the showing line", () => {
    render(<ScopingPage view={view()} />);
    expect(screen.getByText(/1 In · 1 Out · showing 10 of 12/)).toBeTruthy();
  });

  it("says No release for an unknown release", () => {
    render(<ScopingPage view={null} />);
    expect(screen.getByRole("heading", { name: "No release" })).toBeTruthy();
  });
});
