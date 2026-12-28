// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import { ScopingPack } from "../components/jasper/ScopingPack.tsx";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(cleanup);
const requirement = { key: "F1", title: "Deliver", revision: 2, covers: null };
const criterion = { key: "AC1", title: "Arrived", revision: 1, covers: "F1" };
const item = { key: "C-1", expected: "original", revision: 1, links: { requirement, criterion },
  text: "Shipping", reviewer: "Lead", fields: ["Address"], recipients: ["Dispatch"], lawfulGround: "Consent",
  staffRule: "SR-1" as const, complete: true, checked: false, canCheck: false, reason: "Only IO" };
const pack = { available: true as const, canRecord: true, io: false, editable: true, items: [item],
  nextClaim: "C-2", nextPurpose: "P-1", requirements: [requirement], tests: [criterion] };
const button = (name: string) => screen.getByRole("button", { name });

it("keeps PM edits and the displayed versions when the save is stale", async () => {
  const save = vi.fn(async () => ({ error: "This item changed." }));
  const { rerender } = render(<ScopingPack pack={pack} save={save} />);
  fireEvent.click(button("Change"));
  fireEvent.change(screen.getByRole("textbox", { name: "Claim" }), { target: { value: "New claim" } });
  rerender(<ScopingPack pack={{ ...pack, requirements: [{ ...requirement, revision: 3 }] }} save={save} />);
  fireEvent.click(button("Save"));
  await screen.findByRole("alert");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ expected: "original", requirement: { key: "F1", revision: 2 } }));
  screen.getByDisplayValue("New claim");
  button("Reload Scoping");
  fireEvent.click(button("Cancel"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("requires an independent IO and lets that IO check document items", () => {
  const save = vi.fn(async () => ({ error: null }));
  const reason = "You wrote this version, so another person must check it.";
  const { rerender } = render(<ScopingPack pack={{ ...pack, io: true, items: [{ ...item, reason }] }} save={save} />);
  expect((button("Mark as checked") as HTMLButtonElement).disabled).toBe(true);
  screen.getByText(reason);
  rerender(<ScopingPack pack={{ ...pack, io: true, canRecord: false, items: [{ ...item, links: null, canCheck: true }] }} save={save} />);
  expect(screen.queryByText("Change")).toBeNull();
  fireEvent.click(button("Mark as checked"));
  expect(save).toHaveBeenCalledWith({ action: "check", key: "C-1", expected: "original" });
});

it("only opens check 7 for readers and explains missing evidence", () => {
  const view: ScopingView = {
    header: { initiative: "PRJ-14", release: "R1", title: "Delivery", business: "Stock", stage: 3, stageName: "Scoping", state: "active" },
    scope: [], scopeCounts: { total: 0, in: 0, out: 0 }, requirements: [], criteria: [], questions: [], actions: [], risks: [],
    decisions: [], signoffs: [], popia: [], coverage: "draft", checks: [{ id: "check-7", pass: false, label: "Pack v2", gaps: ["Missing"] }],
  };
  const onSection = vi.fn();
  const { rerender } = render(<ScopingPage view={view} />);
  expect(screen.queryByRole("button", { name: /Complete the pack/ })).toBeNull();
  const empty = { ...view, pack: { ...pack, items: [], tests: [], nextClaim: "C-1" } };
  rerender(<ScopingPage view={empty} onSection={onSection} />);
  fireEvent.click(screen.getByRole("button", { name: /Complete the pack/ }));
  expect(onSection).toHaveBeenCalledWith("pack");
  rerender(<ScopingPage view={empty} section="pack" />);
  screen.getByText("Add a requirement and its acceptance test first.");
  expect(screen.queryByText("Add claim")).toBeNull();
  rerender(<ScopingPage view={{ ...view, pack: { available: false } }} section="pack" />);
  screen.getByText("The pack could not be read. Reload Scoping.");
});
