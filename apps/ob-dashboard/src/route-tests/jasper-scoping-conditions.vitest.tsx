// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingConditions } from "../components/jasper/ScopingConditions.tsx";

afterEach(cleanup);
const row = { key: "0-fixtures", step: 0, owner: "", evidence: "", passRule: "", validity: "" };
const conditions = { canEdit: true, current: false, available: true, revision: 2, rows: [row] };

it("keeps stale PM edits until cancel and blocks invalid or empty plans", async () => {
  const save = vi.fn(async () => ({ error: "Reload Scoping before trying again." }));
  const { rerender } = render(<ScopingConditions conditions={conditions} save={save} />);
  screen.getByText(/save a new revision/);
  fireEvent.click(screen.getByText(/Step 0 ·/));
  fireEvent.click(screen.getByText("Edit"));
  const owner = screen.getByLabelText("Owner");
  fireEvent.click(screen.getByText("Save"));
  screen.getByText(/at least one field/);
  for (const value of [" Lead", "Lead ", "<tag>", "x".repeat(301)]) {
    fireEvent.change(owner, { target: { value } });
    fireEvent.click(screen.getByText("Save"));
    screen.getByText(/plain text/);
  }
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(owner, { target: { value: "Lead" } });
  rerender(<ScopingConditions conditions={{ ...conditions, revision: 3 }} save={save} />);
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText(/Reload Scoping/);
  expect(save).toHaveBeenCalledWith({ expected: 2, rows: [{ ...row, owner: "Lead" }] });
  screen.getByDisplayValue("Lead");
  fireEvent.click(screen.getByText("Cancel"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByDisplayValue("Lead")).toBeNull();
  rerender(<ScopingConditions conditions={{ ...conditions, canEdit: false }} save={save} />);
  expect(screen.queryByText("Edit")).toBeNull();
  rerender(<ScopingConditions conditions={{ ...conditions, available: false }} save={save} />);
  expect(screen.queryByText("Edit")).toBeNull();
  screen.getByText(/Pack links unavailable/);
});

it("explains who adds the first conditions", () => {
  render(<ScopingConditions conditions={{ ...conditions, revision: 0 }} save={vi.fn()} />);
  screen.getByText(/No conditions yet. The PM records/);
  expect(screen.queryByText("Revision 0")).toBeNull();
  screen.getByRole("button", { name: "Add" });
});
