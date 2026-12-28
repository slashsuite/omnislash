// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingEvidence } from "../components/jasper/ScopingEvidence.tsx";

afterEach(cleanup);
const choice = { key: "Q1", store: "question", title: "Delivery time", revision: 2 };
const row = { key: "C-1", owner: "", ownerPersonId: 0, expected: 0, seq: 0, links: [], inputs: [],
  confirmedAt: null, canConfirm: false, changedSinceValidation: true, complete: true, dependents: ["notice"] };
const evidence = { choices: [choice], rows: [row] };

it("preserves a refused owner and link draft without sending titles or revisions", async () => {
  const assign = vi.fn(async () => ({ error: "Choose an active staff member." }));
  render(<ScopingEvidence evidence={evidence} actions={{ assign, confirm: vi.fn(), owners: [{ id: 4, name: "Lee" }] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Assign owner" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "4" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Delivery time/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save owner and links" }));
  await screen.findByRole("alert");
  expect(assign).toHaveBeenCalledWith({ key: "C-1", expected: 0, ownerPersonId: 4, inputs: [{ store: "question", key: "Q1" }] });
  screen.getByDisplayValue("Lee");
  screen.getByRole("checkbox", { checked: true });
});

it("only offers confirmation on the viewer's eligible rows", () => {
  const confirm = vi.fn(async () => ({ error: null }));
  const owned = { ...row, owner: "Lee", ownerPersonId: 4, expected: 2, seq: 1, canConfirm: true,
    inputs: [{ key: "Q1", store: "question", revision: 2 }], links: [{ key: "Q1", store: "question" }] };
  render(<ScopingEvidence evidence={{ ...evidence, rows: [owned, { ...row, key: "P-1" }] }} actions={{ confirm }} />);
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(confirm).toHaveBeenCalledWith({ key: "C-1", expected: 2, seq: 1, inputs: owned.inputs });
});

it("requires explicit removal of an unavailable link before saving a replacement owner", () => {
  const assign = vi.fn(async () => ({ error: null }));
  const item = { ...row, owner: "Lee", ownerPersonId: 4, expected: 1,
    links: [{ store: "question", key: "Q1" }, { store: "process", key: "current" }] };
  render(<ScopingEvidence evidence={{ ...evidence, rows: [item] }}
    actions={{ assign, confirm: vi.fn(), owners: [{ id: 4, name: "Lee" }, { id: 5, name: "Alex" }] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Change owner or links" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "5" } });
  const save = screen.getByRole("button", { name: "Save owner and links" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Remove current" }));
  fireEvent.click(save);
  expect(assign).toHaveBeenCalledWith({ key: "C-1", expected: 1, ownerPersonId: 5, inputs: [{ store: "question", key: "Q1" }] });
});

it("requires a listed replacement when the recorded owner has left", () => {
  const item = { ...row, owner: "Former owner", ownerPersonId: 4, expected: 1, links: [{ store: "question", key: "Q1" }] };
  render(<ScopingEvidence evidence={{ ...evidence, rows: [item] }}
    actions={{ assign: vi.fn(), confirm: vi.fn(), owners: [{ id: 5, name: "Alex" }] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Change owner or links" }));
  screen.getByDisplayValue("Choose an owner");
  const save = screen.getByRole("button", { name: "Save owner and links" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "5" } });
  expect(save.disabled).toBe(false);
});
