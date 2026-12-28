// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingPlans } from "../components/jasper/ScopingPlans.tsx";

afterEach(cleanup);

const plans = {
  fallback: { action: "Switch to paper", level: "Warehouse", afterStepThree: "Count again", owner: "lead@example.test" },
  fallbackRevision: 2, incidentRevision: 4, incident: null, canEdit: true,
};
const fallback = () => within(screen.getByRole("region", { name: "Fallback plan" }));
const incident = () => within(screen.getByRole("region", { name: "Incident response" }));

it("shows valid values and distinguishes invalid from missing even without edit access", () => {
  const { rerender } = render(<ScopingPlans plans={{ ...plans, canEdit: false }} save={vi.fn()} />);
  expect(screen.queryByRole("button")).toBeNull();
  fallback().getByText("Switch to paper");
  incident().getByText("Revision 4");
  incident().getByText("The latest plan is invalid.");
  rerender(<ScopingPlans plans={{ ...plans, fallback: null, fallbackRevision: 0, incidentRevision: 0 }} save={vi.fn()} />);
  incident().getByText(/No incident plan yet. The PM records/);
  fallback().getByText(/No fallback plan yet. The PM records/);
  expect(screen.queryByText("Revision 0")).toBeNull();
  expect(screen.getAllByRole("button", { name: "Add" })).toHaveLength(2);
});

it("disables submission while saving and retains the draft on failure until cancelled", async () => {
  const pending = Promise.withResolvers<{ error: string }>();
  const save = vi.fn(() => pending.promise);
  render(<ScopingPlans plans={plans} save={save} />);
  fireEvent.click(fallback().getByText("Edit"));
  fireEvent.change(screen.getByLabelText("Fallback action"), { target: { value: "Call desk" } });
  fireEvent.click(screen.getByText("Save"));
  expect((screen.getByText("Saving…") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText("Saving…"));
  expect(save).toHaveBeenCalledTimes(1);
  pending.resolve({ error: "Reload before retrying." });
  expect((await screen.findByRole("alert")).textContent).toContain("Reload");
  screen.getByDisplayValue("Call desk");
  fireEvent.click(screen.getByText("Cancel"));
  fallback().getByText("Switch to paper");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("saving one section leaves the other draft bound to the revision it started on", async () => {
  const save = vi.fn(async () => ({ error: null }));
  const { rerender } = render(<ScopingPlans plans={plans} save={save} />);
  fireEvent.click(fallback().getByText("Edit"));
  fireEvent.click(incident().getByText("Edit"));
  const incidentFields = incident().getAllByRole("textbox");
  expect(incidentFields).toHaveLength(8);
  for (const field of incidentFields) fireEvent.change(field, { target: { value: "Draft" } });
  fireEvent.click(fallback().getByText("Save"));
  await fallback().findByText("Edit");
  rerender(<ScopingPlans plans={{ ...plans, fallbackRevision: 3, incidentRevision: 5 }} save={save} />);
  incident().getByText("Revision 4");
  expect(incident().getAllByDisplayValue("Draft")).toHaveLength(8);
  fireEvent.click(incident().getByText("Save"));
  await incident().findByText("Edit");
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "incident", expected: 4 }));
});
