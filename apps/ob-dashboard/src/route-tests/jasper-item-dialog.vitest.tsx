// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import type { Editor } from "../components/jasper/ScopingEditor.tsx";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const view: ScopingView = {
  header: { initiative: "Example", release: "R1", title: "Dispatch", business: "Shop", stage: 3, stageName: "Scoping", state: "active" },
  scope: [], scopeCounts: { total: 0, in: 0, out: 0 }, requirements: [], criteria: [], risks: [], checks: [], coverage: "draft",
  popia: [{ key: "Q2", discovery: true, decision: "open" }],
  questions: [
    { key: "Q1", title: "Where?", open: true, blocking: false },
    { key: "Q2", title: "When?", open: true, blocking: true, owner: "Sam", due: "2027-01-12", testKey: "AC3" },
  ],
};
const second = { id: "second", key: "Q2", kind: "question", title: "When?", revision: 7, fields: { owner: "Private draft", blocking: true } };
function fixture(): Editor {
  return {
    records: [{ ...second, id: "first", key: "Q1", revision: 1 }, { ...second, id: "other", kind: "risk" }, second],
    save: vi.fn(async () => ({})), reload: vi.fn(async () => {}),
  };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
function open() {
  const trigger = button(/When/);
  fireEvent.click(trigger);
  return trigger;
}

it("saves the selected question at its original revision and retains filters", async () => {
  const editor = fixture();
  const { rerender } = render(<ScopingPage register="questions" view={view} editor={editor} />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "?" } });
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "Open" } });
  const trigger = open();
  const details = within(screen.getByRole("dialog", { name: /Q2.*When/ }));
  expect(details.getByText(/AC3.*2027-01-12/)).toBeTruthy();
  expect(details.getByText(/Sam/)).toBeTruthy();
  expect(details.queryByText(/Private draft/)).toBeNull();
  fireEvent.click(details.getByRole("button", { name: "Edit" }));
  rerender(<ScopingPage register="questions" view={view} editor={{ ...editor, records: [{ ...second, revision: 8 }] }} />);
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Which day?" } });
  fireEvent.click(button("Save"));
  expect(editor.save).toHaveBeenCalledWith({ id: "second", kind: "question", expect: 7, fields: expect.objectContaining({ title: "Which day?" }) });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Showing 2 of 2")).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
  expect(screen.getByDisplayValue("?")).toBeTruthy();
  expect(screen.getByDisplayValue("Open")).toBeTruthy();
});

it("keeps a conflicting draft until discard is confirmed", async () => {
  const editor = fixture();
  editor.save = async () => ({ error: "Changed elsewhere", stale: true });
  render(<ScopingPage register="questions" view={view} editor={editor} />);
  const trigger = open();
  fireEvent.click(button("Edit"));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Keep me" } });
  fireEvent.click(button("Save"));
  expect((await screen.findByRole("alert")).textContent).toBe("Changed elsewhere");
  expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirm);
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(screen.getByDisplayValue("Keep me")).toBeTruthy();
  fireEvent.click(button("Cancel"));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(trigger);
});

it("allows viewing during inline drafts, without permission and for unsupported items", () => {
  const editor = fixture();
  const { rerender } = render(<ScopingPage register="questions" view={view} editor={editor} />);
  fireEvent.click(button("+ Add"));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Unfinished" } });
  open();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  fireEvent.click(button("Close"));
  expect(screen.getByDisplayValue("Unfinished")).toBeTruthy();
  fireEvent.click(button("Cancel"));
  rerender(<ScopingPage register="popia" view={view} editor={editor} />);
  fireEvent.click(button(/Discovery/));
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  rerender(<ScopingPage register="questions" view={view} />);
  open();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

it("returns focus to the register when the saved item leaves the filter", async () => {
  const editor = fixture();
  const { rerender } = render(<ScopingPage register="questions" view={view} editor={editor} />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "When" } });
  open();
  fireEvent.click(button("Edit"));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Which day?" } });
  const updated = { ...view, questions: view.questions.map(x => ({ ...x, title: "Which day?" })) };
  rerender(<ScopingPage register="questions" view={updated} editor={editor} />);
  fireEvent.click(button("Save"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("No matching records.")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Questions" }));
});

it("keeps focus inside during save and retains input if the record becomes unavailable", async () => {
  const editor = fixture();
  let finish!: () => void;
  editor.save = () => new Promise(resolve => { finish = () => resolve({ error: "Try again" }); });
  const { rerender } = render(<ScopingPage register="questions" view={view} editor={editor} />);
  open();
  fireEvent.click(button("Edit"));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "My draft" } });
  fireEvent.click(button("Save"));
  expect(document.activeElement).toBe(button("Close"));
  fireEvent.keyDown(button("Close"), { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();
  finish();
  await screen.findByText("Try again");
  rerender(<ScopingPage register="questions" view={view} editor={{ ...editor, records: [] }} />);
  expect(screen.getByDisplayValue("My draft")).toBeTruthy();
  expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
});
