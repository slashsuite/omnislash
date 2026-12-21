// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProcessEditor } from "../components/jasper/CurrentProcessPage.tsx";

afterEach(cleanup);
it("records explicit empty sections and clears held input", async () => {
  const save = vi.fn(async () => "Held for review");
  render(<ProcessEditor initial={null} save={save} />);
  fireEvent.click(screen.getByRole("button", { name: "Add step" }));
  fireEvent.change(screen.getByLabelText("Step 1"), { target: { value: "Check labels" } });
  fireEvent.click(screen.getByLabelText("No exceptions"));
  fireEvent.click(screen.getByLabelText("No handoffs"));
  fireEvent.click(screen.getByRole("button", { name: "Save evidence" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Held"));
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      noExceptions: true,
      noHandoffs: true,
      steps: [expect.objectContaining({ step: "Check labels" })],
    }),
  );
  expect(screen.queryByDisplayValue("Check labels")).toBeNull();
});

import { Baseline } from "../components/jasper/Baseline.tsx";
it("submits only team totals and offers recovery after a stale edit", async () => {
  const save = vi.fn(async () => "Stale evidence");
  render(
    <Baseline
      baseline={{
        version: { id: "TEST-1/R1", revision: 0, process: 1, map: 1, staff: 3, pmSigned: false },
        hold: false,
        allowed: true,
        ready: false,
        next: "PM to save a new baseline version",
        approvedOn: "2026-12-07",
        firstUse: "2026-12-08",
        evidence: null,
        pm: null,
        owner: null,
        gaps: [],
      }}
      canEdit
      canAgree={false}
      canApprove={false}
      save={save}
    />,
  );
  for (const [name, value] of Object.entries({ Cases: "60", "People sampled": "4", "Median minutes per case": "6" }))
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  fireEvent.submit(screen.getByRole("form", { name: "Team totals" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(save).toHaveBeenCalledWith({
    type: "totals",
    cases: 60,
    people: 4,
    median: 6,
    method: "Timed cases",
    source: "Work register",
    measuredBy: "PM with team",
  });
  expect(screen.getByRole("button", { name: "Reload evidence" })).toBeTruthy();
});
