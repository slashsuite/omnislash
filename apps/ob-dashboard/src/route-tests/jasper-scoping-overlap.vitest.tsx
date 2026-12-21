// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingOverlap } from "../components/jasper/ScopingOverlap.tsx";

afterEach(cleanup);

it("requires confirmation and a due date, offers reload on conflict and hides editing from a viewer", async () => {
  const review = { today: "2026-12-21", expected: 5, fingerprint: "current", canEdit: true,
    scopeChangedOn: "2026-12-21", dueOn: null, checkedOn: "2026-12-20", reason: "Scope changed." };
  const save = vi.fn(async () => ({ error: "Reload Scoping and review again." }));
  const { rerender } = render(<ScopingOverlap review={review} save={save} />);
  const submit = screen.getByRole("button", { name: "Record review" });
  fireEvent.click(submit);
  expect(screen.getByRole("alert").textContent).toContain("Confirm");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(submit);
  expect(screen.getByRole("alert").textContent).toContain("today");
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Next review due/), { target: { value: review.today } });
  fireEvent.click(submit);
  await screen.findByRole("button", { name: "Reload" });
  expect(save).toHaveBeenCalledWith({ confirmed: true, dueOn: review.today, expected: 5, fingerprint: "current" });
  rerender(<ScopingOverlap review={{ ...review, canEdit: false }} save={save} />);
  expect(screen.queryByRole("checkbox")).toBeNull();
  screen.getByText("Scope changed.");
});
