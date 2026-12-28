// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PopiaPage } from "../components/jasper/PopiaPage.tsx";
import { ReadinessChecks } from "../components/jasper/ReadinessChecks.tsx";
import { checkActions } from "../lib/check-actions.ts";

afterEach(cleanup);

function page(role: "pm" | "io" | "deputy" | "viewer", status = "Waiting for IO") {
  const save = vi.fn().mockResolvedValue("Stale POPIA revision. Reload items.");
  const reload = vi.fn().mockResolvedValue(undefined);
  const detail = { applicable: 1, reason: null, evidence: [], recordedBy: "manager", recordedAt: null, decidedBy: null, exception: false,
    exceptionEvidence: [], reopenedReason: null, changed: false, own: role === "deputy" };
  const component = (discovery = true, revision = 3) => <PopiaPage save={save} reload={reload} view={{
    initiative: "TEST-1", release: "R1", revision: 1, workspace: "test",
    canRecord: role === "pm", canDecide: role === "io" || role === "deputy", canReopen: role !== "viewer",
    readOnly: role === "viewer" ? "The package is frozen." : "",
    rows: [{ id: "POP-1", name: "Accountability", status, discovery, revision, ...(role !== "viewer" && { detail }) }],
  }} />;
  const { rerender } = render(component());
  return { save, reload, update: (discovery: boolean, revision: number) => rerender(component(discovery, revision)) };
}

it("keeps the PM draft until reload after a stale save", async () => {
  const { save, reload } = page("pm");
  expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  const title = screen.getByLabelText<HTMLInputElement>("Evidence title");
  fireEvent.change(title, { target: { value: "Log" } });
  fireEvent.change(screen.getByLabelText("Evidence note"), { target: { value: "Review" } });
  fireEvent.click(screen.getByRole("button", { name: "Save record" }));
  await screen.findByRole("alert");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ type: "record", title: "Log", revision: 3 }));
  expect(title.value).toBe("Log");
  fireEvent.click(screen.getByRole("button", { name: "Reload items" }));
  expect(reload).toHaveBeenCalledOnce();
});

it("lets the IO reject without changing the PM record", () => {
  const { save } = page("io");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  expect(save).toHaveBeenCalledWith({ type: "sign", id: "POP-1", revision: 3, decision: "adverse" });
});

it("explains why the deputy cannot sign their own record", () => {
  page("deputy");
  for (const name of ["Clear", "Reject"]) expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  expect(screen.getByText(/cannot decide their own record/)).toBeTruthy();
});

it("locks decided marks and asks for a reason to reopen", () => {
  const { save } = page("pm", "Rejected");
  expect(screen.getByRole<HTMLInputElement>("checkbox").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Reason to reopen"), { target: { value: "Correct log" } });
  fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
  expect(save).toHaveBeenCalledWith({ type: "reopen", id: "POP-1", revision: 3, reason: "Correct log" });
});

it("explains read-only access without controls", () => {
  page("viewer");
  expect(screen.getByText("The package is frozen.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("links freeze check six to this release", () => {
  const { rows } = checkActions("scoping", [{ id: "check-6", label: "POPIA", pass: false, gaps: [] }]);
  render(<ReadinessChecks rows={rows} view={{ header: { initiative: "TEST-1", release: "R2" } } as never} names={{}} go={vi.fn()} />);
  expect(screen.getByRole("link", { name: "Complete the POPIA items." }).getAttribute("href")).toBe("/projects/releases/TEST-1/R2/popia");
});


it("keeps unsaved evidence when discovery marks change", () => {
  const { update, save } = page("pm", "To record");
  update(false, 3);
  fireEvent.change(screen.getByLabelText("Evidence title"), { target: { value: "Log" } });
  fireEvent.change(screen.getByLabelText("Evidence note"), { target: { value: "Review" } });
  update(true, 4);
  expect(screen.getByLabelText<HTMLInputElement>("Evidence title").value).toBe("Log");
  fireEvent.click(screen.getByRole("button", { name: "Save record" }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "Log", note: "Review", revision: 4 }));
});
