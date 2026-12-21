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
