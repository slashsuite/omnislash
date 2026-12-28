// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import { ScopingStaffRules } from "../components/jasper/ScopingStaffRules.tsx";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(cleanup);
const header = { initiative: "PRJ-14", release: "R1", title: "Delivery", business: "Stock", stage: 3, stageName: "Scoping", state: "active" };
const sr1 = { rule: "SR-1", revision: 4, state: "Approved", next: "no action.", applicability: "used",
  policy: undefined, approvedOn: "2026-01-01", endsOn: "2026-04-01", completedOn: undefined, expired: false,
  copies: [{ number: 1, deleted: false }, { number: 2, deleted: false }], canRecord: false, recordReason: null,
  canSetDate: false, dateReason: null, canApprove: false, approveReason: null, canConfirmDeletion: false, deletionReason: null } as const;
const sr4 = { ...sr1, rule: "SR-4" as const, state: "Waiting for PM", approvedOn: undefined, endsOn: undefined,
  next: "the PM sets the application end date.", copies: [], canRecord: true, canSetDate: true };
const rules = { available: true as const, pm: true, io: false, sr1: { ...sr1, copies: [...sr1.copies] }, sr4 };
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("binds confirmation to the selected date", () => {
  const save = vi.fn(async () => ({ error: null }));
  render(<ScopingStaffRules header={header} rules={rules} save={save} />);
  screen.getByText("Next: the PM sets the application end date.");
  const date = screen.getByLabelText("Application end date");
  fireEvent.change(date, { target: { value: "2030-01-01" } });
  expect(button("Set end date").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(date, { target: { value: "2030-01-02" } });
  expect(button("Set end date").disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(button("Set end date"));
  expect(save).toHaveBeenCalledWith({ rule: "SR-4", revision: 4, action: "date", applicationEnd: "2030-01-02" });
});

it("keeps policy text after a stale save", async () => {
  render(<ScopingStaffRules header={header} rules={rules} save={async () => ({ error: "This rule changed." })} />);
  fireEvent.click(screen.getByRole("radio", { name: "Used" }));
  for (const field of screen.getAllByRole("textbox")) fireEvent.change(field, { target: { value: "Draft" } });
  fireEvent.click(button("Save SR-4"));
  await screen.findByRole("alert");
  expect(screen.getAllByDisplayValue("Draft")).toHaveLength(7);
  button("Reload Scoping");
});

it("blocks author approval and only confirms an expired sample", () => {
  const save = vi.fn(async () => ({ error: null }));
  const reason = "Another IO must approve.";
  const io = { ...rules, io: true, pm: false, sr4: { ...sr4, canRecord: false, approveReason: reason } };
  const { rerender } = render(<ScopingStaffRules header={header} rules={io} save={save} />);
  expect(button("Approve SR-4").disabled).toBe(true);
  screen.getByText(reason);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByText(/Confirm deletion/)).toBeNull();
  rerender(<ScopingStaffRules header={header} rules={{ ...io, sr1: { ...rules.sr1, expired: true, canConfirmDeletion: true },
    sr4: { ...sr4, canApprove: true } }} save={save} />);
  fireEvent.click(button("Confirm deletion of copy 2"));
  expect(save).toHaveBeenCalledWith({ rule: "SR-1", revision: 4, action: "delete", copy: 2 });
});

it("links check 8 only for staff rule readers and fails closed on read errors", () => {
  const view: ScopingView = { header, scope: [], scopeCounts: { total: 0, in: 0, out: 0 }, requirements: [], criteria: [],
    questions: [], actions: [], risks: [], decisions: [], signoffs: [], popia: [], coverage: "draft",
    checks: [{ id: "check-8", pass: false, label: "Staff rules", gaps: ["Missing"] }] };
  const onSection = vi.fn();
  const { rerender } = render(<ScopingPage view={view} />);
  expect(screen.queryByRole("button", { name: /Record the staff rule evidence/ })).toBeNull();
  rerender(<ScopingPage view={{ ...view, staffRules: rules }} onSection={onSection} />);
  fireEvent.click(button("Record the staff rule evidence."));
  expect(onSection).toHaveBeenCalledWith("staff");
  rerender(<ScopingPage view={{ ...view, staffRules: { available: false } }} section="staff" />);
  screen.getByText("The staff rules could not be read. Reload Scoping.");
  expect(screen.queryByRole("radio")).toBeNull();
});
