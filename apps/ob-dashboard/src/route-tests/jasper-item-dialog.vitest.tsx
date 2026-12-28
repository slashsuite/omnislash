// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import type { Editor } from "../components/jasper/ScopingEditor.tsx";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const view: ScopingView = {
  header: { initiative: "Example", release: "R1", title: "Dispatch", business: "Shop", stage: 3, stageName: "Scoping", state: "active" },
  scope: [], scopeCounts: { total: 0, in: 0, out: 0 }, requirements: [], criteria: [], decisions: [], signoffs: [], actions: [], risks: [], checks: [], coverage: "draft",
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
  expect(document.activeElement).toBe(button("Close"));
  expect(button("Edit")).toBeTruthy();
  fireEvent.click(button("Close"));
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

it.each([false, true])("keeps the answer after a refused save (stale %s) until discard", async stale => {
  const editor = fixture();
  editor.save = vi.fn(async () => ({ error: "Try again", stale }));
  render(<ScopingPage register="questions" view={view} editor={editor} />);
  open();
  fireEvent.click(button("Answer and close"));
  const field = screen.getByLabelText("Answer");
  expect(document.activeElement).toBe(field);
  expect(screen.queryByLabelText("Title")).toBeNull();
  fireEvent.change(field, { target: { value: "At noon" } });
  fireEvent.click(button("Answer and close"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(editor.save).toHaveBeenCalledWith({ kind: "question", id: second.id, expect: 7, fields: {}, resolution: "At noon" });
  expect((button("Answer and close") as HTMLButtonElement).disabled).toBe(stale);
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm", confirm);
  fireEvent.click(button("Close"));
  expect(confirm).toHaveBeenCalledWith("Discard unsaved changes?");
  expect(screen.getByDisplayValue("At noon")).toBe(field);
});

it("shows a closed question's answer to readers and never offers to answer it again", () => {
  const closed = { ...view.questions[1]!, open: false };
  const { rerender } = render(<ScopingPage register="questions" view={{ ...view, questions: [{ ...closed, answer: "At noon" }] }} />);
  open();
  expect(screen.getByText("At noon")).toBeTruthy();
  expect(screen.queryByText("Answer and close")).toBeNull();
  fireEvent.click(button("Close"));
  rerender(<ScopingPage register="questions" view={{ ...view, questions: [closed] }} editor={fixture()} />);
  open();
  expect(screen.getByText("No answer recorded.")).toBeTruthy();
  expect(screen.queryByText("Answer and close")).toBeNull();
  fireEvent.click(button("Close"));
  rerender(<ScopingPage register="risks" view={{ ...view, risks: view.questions }} editor={fixture()} />);
  open();
  expect(button("Edit")).toBeTruthy();
  expect(screen.queryByText("Answer and close")).toBeNull();
});

it.each(["decisions", "signoffs"] as const)("shows the outcome for %s and filters only conditions by status", register => {
  const entry = { open: false, outcome: "Verified", key: second.key, title: "When?", owner: "Dispatch", due: "2027-01-12" };
  render(<ScopingPage register={register} view={{ ...view, [register]: [entry] }} />);
  if (register === "signoffs") {
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "Closed" } });
    expect(button(/When/).textContent).toContain("Closed");
  } else expect(screen.queryByLabelText("Status")).toBeNull();
  expect(screen.queryByText("+ Add")).toBeNull();
  expect(screen.getByLabelText("Owner")).toBeTruthy();
  const row = open();
  expect(row.textContent).toBe(register === "signoffs"
    ? "Q2When?Dispatch · Due 2027-01-12Closed"
    : "Q2When?Outcome · VerifiedDispatch · Due 2027-01-12");
  expect(screen.getByRole("heading", { name: "Outcome" })).toBeTruthy();
  expect(within(screen.getByRole("dialog")).getByText("Verified")).toBeTruthy();
  expect(within(screen.getByRole("dialog")).getAllByRole("button")).toEqual([button("Close")]);
});

it("marks an overdue question in the list and details", () => {
  const late = { ...view.questions[1]!, due: "2001-01-01", overdue: true as const };
  render(<ScopingPage register="questions" view={{ ...view, questions: [late] }} />);
  expect(within(open()).getByText("Overdue")).toBeTruthy();
  expect(within(screen.getByRole("dialog")).getByText("Overdue")).toBeTruthy();
});

it.each([true, false])("confirms the action status change from open=%s at the displayed revision", async open => {
  const row = { key: "A1", title: "Send instructions", open, blocking: false };
  const editor = fixture();
  editor.records = [{ ...row, kind: "action", id: "followup", revision: 3, fields: {} }];
  render(<ScopingPage register="actions" view={{ ...view, actions: [row] }} editor={editor} />);
  fireEvent.click(button(/Send instructions/));
  const label = open ? "Mark as closed" : "Reopen";
  fireEvent.click(button(label));
  expect(document.activeElement).toBe(button(label));
  expect(editor.save).not.toHaveBeenCalled();
  fireEvent.click(button(label));
  await waitFor(() => expect(editor.reload).toHaveBeenCalled());
  expect(editor.save).toHaveBeenCalledWith({ kind: "action", id: "followup", expect: 3, fields: {}, open: !open });
});

it("lets readers inspect actions without changing them", () => {
  const actions = [{ key: "A1", title: "Send instructions", open: true, blocking: false, overdue: true as const }];
  render(<ScopingPage register="actions" view={{ ...view, actions }} />);
  fireEvent.click(button(/Send instructions/));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Edit|Mark as closed|Reopen|Add/ })).toBeNull();
});

it.each(["risks", "questions"] as const)("reopens closed %s without resubmitting blocking or resolution", async register => {
  const editor = fixture();
  const risk = register === "risks";
  const kind = risk ? "risk" : "question";
  const data = { ...view, [register]: [{ ...view.questions[1]!, open: false }] };
  const { rerender } = render(<ScopingPage register={register} view={data} />);
  open();
  screen.getByText(risk ? "No resolution recorded." : "No answer recorded.");
  expect(screen.queryByRole("button", { name: /Edit|Reopen|Resolve risk|Answer and close/ })).toBeNull();
  fireEvent.click(button("Close"));
  rerender(<ScopingPage register={register} view={data} editor={editor} />);
  open();
  expect(screen.queryByRole("button", { name: /Resolve risk|Answer and close/ })).toBeNull();
  fireEvent.click(button("Reopen " + kind));
  screen.getByText(/is removed from this page/);
  fireEvent.click(button("Reopen"));
  await waitFor(() => expect(editor.save).toHaveBeenCalledWith({ kind, id: risk ? "other" : "second", expect: 7, fields: {}, open: true }));
});

it("resolves an open risk with text at its original revision", async () => {
  const editor = fixture();
  render(<ScopingPage register="risks" view={{ ...view, risks: view.questions }} editor={editor} />);
  open();
  expect(screen.queryByText("Reopen risk")).toBeNull();
  fireEvent.click(button("Resolve risk"));
  fireEvent.change(screen.getByLabelText("How was this risk resolved?"), { target: { value: "Checked" } });
  fireEvent.click(button("Resolve risk"));
  await waitFor(() => expect(editor.save).toHaveBeenCalledWith({ kind: "risk", id: "other", expect: 7, fields: {}, resolution: "Checked" }));
});
