// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingCost } from "../components/jasper/ScopingCost.tsx";

afterEach(cleanup);
const cost = { estimate: "ZAR 500 per month", revision: 1, canEdit: true };

it("shows staff the estimate and distinguishes missing from invalid without edit access", () => {
  const viewer = { ...cost, canEdit: false };
  const { rerender } = render(<ScopingCost cost={viewer} save={vi.fn()} />);
  screen.getByText(cost.estimate);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ScopingCost cost={{ ...viewer, estimate: null }} />);
  screen.getByText("The latest estimate is invalid.");
  rerender(<ScopingCost cost={{ ...viewer, estimate: null, revision: 0 }} />);
  screen.getByText(/No cost estimate yet. The architect records/);
  expect(screen.queryByText("Revision 0")).toBeNull();
  rerender(<ScopingCost cost={{ ...cost, estimate: null, revision: 0 }} save={vi.fn()} />);
  screen.getByRole("button", { name: "Add" });
});

it("validates locally and keeps the original revision and stale draft until cancel", async () => {
  const save = vi.fn(async () => ({ error: "Reload Scoping before trying again." }));
  const { rerender } = render(<ScopingCost cost={cost} save={save} />);
  fireEvent.click(screen.getByText("Edit"));
  const field = screen.getByLabelText("Estimated cost including currency and period");
  for (const value of ["", " ZAR", "<b>", "ZAR\n500", "x".repeat(201)]) {
    fireEvent.change(field, { target: { value } });
    fireEvent.click(screen.getByText("Save"));
    expect(screen.getByRole("alert").textContent).toContain("plain text");
  }
  expect(save).not.toHaveBeenCalled();
  const estimate = "ZAR 700 per month";
  fireEvent.change(field, { target: { value: estimate } });
  rerender(<ScopingCost cost={{ ...cost, revision: 2 }} save={save} />);
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/Reload Scoping/);
  expect(save).toHaveBeenCalledWith({ estimate, expected: 1 });
  screen.getByDisplayValue(estimate);
  fireEvent.click(screen.getByText("Cancel"));
  screen.getByText(cost.estimate);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps revision zero hidden when the first draft outlives a refresh", () => {
  const save = vi.fn();
  const { rerender } = render(<ScopingCost cost={{ ...cost, revision: 0, estimate: null }} save={save} />);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  rerender(<ScopingCost cost={cost} save={save} />);
  expect(screen.queryByText("Revision 0")).toBeNull();
});
