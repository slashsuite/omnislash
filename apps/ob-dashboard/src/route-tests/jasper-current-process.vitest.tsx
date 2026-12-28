// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CurrentProcessPage, ProcessEditor } from "../components/jasper/CurrentProcessPage.tsx";
import { ProcessGates } from "../components/jasper/ProcessGates.tsx";
import { Baseline } from "../components/jasper/Baseline.tsx";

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

it("submits only team totals and offers recovery after a stale edit", async () => {
  const save = vi.fn(async () => "Stale evidence");
  const policy = (firstUse: string | null, revision = 0) => (
    <Baseline
      baseline={{
        version: { id: "TEST-1/R1", revision, process: 1, map: 1, staff: 3, pmSigned: false },
        hold: false,
        allowed: true,
        ready: false,
        next: "PM to save a new baseline version",
        approvedOn: "2026-12-07",
        firstUse,
        evidence: null,
        pm: null,
        owner: null,
        gaps: ["Baseline needs measuredBy", "Missing cases", "Missing people", "Missing minutes"],
      }}
      canEdit
      canAgree={false}
      canApprove={false}
      save={save}
    />
  );
  const { rerender } = render(policy(null));
  screen.getByRole("heading", { name: "Baseline" });
  const details = screen.getByText(/Restricted timing sample/).closest("details");
  screen.getByRole("button", { name: "Start collection today" });
  expect(details?.open).toBe(true);
  rerender(policy("2026-12-08", 1));
  screen.getByRole("heading", { name: "Baseline · Version 1" });
  expect(details?.open).toBe(false);
  const summary = screen.getByText("4 gaps");
  expect(summary.closest("details")?.open).toBe(false);
  fireEvent.click(summary);
  expect(screen.getByText("Baseline needs measured by").closest("details")?.open).toBe(true);
  for (const [name, value] of Object.entries({ Cases: "60", "People sampled": "4", "Median minutes per case": "6" }))
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  fireEvent.submit(screen.getByRole("form", { name: "Team totals" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(save).toHaveBeenCalledWith({
    type: "totals",
    cases: 60,
    people: 4,
    median: 6,
    method: "Timed cases",
    source: "Work register",
    measuredBy: "PM with team",
  });
  expect(screen.getByRole("button", { name: "Reload evidence" })).toBeTruthy();
});


it("labels saved estimates and switches the source and attribution with the method", async () => {
  const evidence = {
    cases: 60, people: 4, median: 6, method: "Estimate", source: "Owner estimate", measuredBy: "Process team",
  };
  const view = {
    stage: 2, state: "active", canEdit: true,
    record: { revision: 1, corrections: [], evidence: { steps: [], exceptions: [], handoffs: [], fields: [] } },
    baseline: { version: { revision: 1 }, allowed: true, firstUse: "2026-12-08", evidence, gaps: [] },
  } as unknown as Parameters<typeof CurrentProcessPage>[0]["view"];
  const save = vi.fn(async () => "");
  render(<CurrentProcessPage view={view} params={{ initiative: "sample", release: "first" }} submit={vi.fn()} saveBaseline={save} />);
  screen.getByText("6 min per case · Estimated median");
  screen.getByText("60 cases across 4 people · Estimate");
  screen.getByText("Source · Owner estimate · Estimated by Process team");
  const form = screen.getByRole("form", { name: "Team totals" });
  const method = within(form).getByRole("combobox", { name: "Method" });
  const sources = () => within(within(form).getByRole("combobox", { name: "Source" }))
    .getAllByRole("option").map(option => option.textContent);
  expect(sources()).toEqual(["Owner estimate"]);
  fireEvent.change(method, { target: { value: "Register timestamps" } });
  expect(sources()).toEqual(["Work register", "Team timing log"]);
  within(form).getByRole("combobox", { name: "Measured by" });
  fireEvent.change(method, { target: { value: "Estimate" } });
  expect(sources()).toEqual(["Owner estimate"]);
  within(form).getByRole("combobox", { name: "Estimated by" });
  fireEvent.submit(form);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ type: "totals", ...evidence }));
});

it("keeps the walk in saved order and distinguishes explicit none from missing evidence", () => {
  const long = "Inventory".repeat(20);
  render(<ProcessGates drafter={null} evidence={{
    steps: [
      { lane: "Clerk", path: "Main", step: "Count" },
      { lane: "Lead", path: "Alternate", step: "Review" },
      { lane: long, path: "Main", step: long },
      { lane: "", path: long, step: "" },
      { lane: "Lead", path: "", step: "Close" },
      { lane: "", path: "Main", step: "File" },
    ],
    noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [],
    fields: [{ name: "Item", location: "Shelf", source: "List", sensitive: false, handling: "Keep" }],
  }} />);
  expect(screen.getAllByRole("heading").map(node => node.textContent)).toEqual(["Process walk", "Exceptions", "Handoffs", "Data map"]);
  const walk = within(screen.getByRole("region", { name: "Process walk" }));
  const flow = within(walk.getByRole("list", { name: "Recorded steps" }));
  expect(flow.getAllByRole("listitem").map(row => row.textContent)).toEqual([
    "1Role: ClerkPath: MainStep: Count",
    "2Role: LeadPath: AlternateStep: Review",
    `3Role: ${long}Path: MainStep: ${long}`,
    `4Role: Not recordedPath: ${long}Step: Not recorded`,
    "5Role: LeadPath: Not recordedStep: Close",
    "6Role: Not recordedPath: MainStep: File",
  ]);
  const diagram = within(walk.getByRole("region", { name: "Process diagram" }));
  expect(diagram.getAllByRole("strong").map(label => label.textContent)).toEqual(["Clerk", "Lead", long, "Not recorded"]);
  const links = diagram.getAllByRole("link");
  expect(links.map(link => [link.style.gridRow, link.style.gridColumn, link.getAttribute("aria-label")])).toEqual([
    ["1", "2", "Step 1, Clerk"],
    ["2", "3", "Step 2, Lead"],
    ["3", "4", `Step 3, ${long}`],
    ["4", "5", "Step 4, Not recorded"],
    ["2", "6", "Step 5, Lead"],
    ["4", "7", "Step 6, Not recorded"],
  ]);
  const cards = flow.getAllByRole("listitem");
  links.forEach((link, index) => {
    expect(document.querySelector(link.getAttribute("href")!)).toBe(cards[index]);
  });
  expect(screen.getByText("No exceptions")).toBeTruthy();
  expect(screen.getByText("No handoffs")).toBeTruthy();
  for (const name of ["Exceptions", "Handoffs"]) {
    expect(within(screen.getByRole("region", { name })).queryByText("Not recorded")).toBeNull();
  }
  expect(screen.getByText("No")).toBeTruthy();
  expect(screen.getByText("Keep")).toBeTruthy();
  expect(screen.getAllByText("Lead · Process owner")).toHaveLength(3);
  expect(screen.getByText("Lead · Data owner")).toBeTruthy();
});

it("keeps a single step in the list at every width", () => {
  render(<ProcessGates drafter={null} evidence={{
    steps: [{ lane: "Clerk", path: "Main", step: "Count" }],
    noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [], fields: [],
  }} />);
  expect(screen.getByRole("list", { name: "Recorded steps" }).textContent).toContain("Count");
  expect(screen.queryByRole("region", { name: "Process diagram" })).toBeNull();
  expect(screen.queryByText(/recorded order only/)).toBeNull();
});

it("shows partial saved rows even without steps and treats markup as text", () => {
  render(<ProcessGates drafter={null} evidence={{
    steps: [], noExceptions: false, exceptions: [{ exception: "<b>Broken</b>" }, { exception: "" }],
    noHandoffs: false, handoffs: [{ today: "Log", destination: "" }],
    fields: [{ name: "", location: "", source: "", sensitive: true, handling: "" }],
  }} />);
  expect(screen.queryByText("Not drafted yet")).toBeNull();
  expect(screen.getByText("<b>Broken</b>")).toBeTruthy();
  expect(screen.getByText("Log")).toBeTruthy();
  expect(screen.getByText("Yes")).toBeTruthy();
  expect(screen.getAllByText("Not recorded")).toHaveLength(7);
  expect(screen.getAllByText("Gate met when")).toHaveLength(4);
});

it("folds the data map only above ten fields and reports sensitive fields", () => {
  const map = (length: number) => <ProcessGates drafter={null} evidence={{
    steps: [], noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [],
    fields: Array.from({ length }, (_, i) => ({
      name: "Item " + i, location: "Shelf", source: "List", sensitive: i < 3, handling: "Keep",
    })),
  }} />;
  const { rerender } = render(map(10));
  expect(screen.getByText("Item 9").closest("details")).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByRole("group", { name: "Filter fields" })).toBeNull();
  rerender(map(11));
  const summary = screen.getByText("11 fields, 3 sensitive");
  const details = screen.getByText("Item 10").closest("details");
  expect(details?.open).toBe(false);
  fireEvent.click(summary);
  expect(details?.open).toBe(true);
  screen.getByText("Showing 11 of 11");
});

it("finds a field by its text, its handling or its sensitivity", () => {
  render(<ProcessGates drafter={null} evidence={{
    steps: [], noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [],
    fields: Array.from({ length: 12 }, (_, i) => ({
      name: "Item " + i, location: i === 2 ? "" : "Shelf", source: i ? "List" : "Ledger", sensitive: i < 3, handling: i < 9 ? "Keep" : i < 11 ? "Drop" : "",
    })),
  }} />);
  fireEvent.click(screen.getByText("12 fields, 3 sensitive"));
  const filters = within(screen.getByRole("group", { name: "Filter fields" }));
  expect(filters.getAllByRole("button").map(button => button.textContent))
    .toEqual(["All 12", "Sensitive 3", "Keep 9", "Drop 2", "Not recorded 1"]);
  fireEvent.click(filters.getByRole("button", { name: "Drop 2" }));
  screen.getByText("Showing 2 of 12");
  expect(screen.queryByText("Item 8")).toBeNull();
  screen.getByText("Item 9");
  fireEvent.click(filters.getByRole("button", { name: "All 12" }));
  fireEvent.click(filters.getByRole("button", { name: "Sensitive 3", pressed: false }));
  screen.getByText("Showing 3 of 12");
  expect(screen.queryByText("Item 9")).toBeNull();
  screen.getByText("Item 2");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search fields" }), { target: { value: " ledger " } });
  screen.getByText("Showing 1 of 12");
  expect(screen.queryByText("Item 2")).toBeNull();
  screen.getByText("Item 0");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "not recorded" } });
  screen.getByText("Showing 1 of 12");
  screen.getByText("Item 2");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "none of these" } });
  screen.getByText("Showing 0 of 12");
});

it("offers no handling filters when most texts differ", () => {
  render(<ProcessGates drafter={null} evidence={{
    steps: [], noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [],
    fields: Array.from({ length: 11 }, (_, i) => ({ name: "Item " + i, location: "", source: "", sensitive: false, handling: "Rule " + i })),
  }} />);
  fireEvent.click(screen.getByText("11 fields, 0 sensitive"));
  expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["All 11", "Sensitive 0"]);
});

it("links phase boundaries to grouped steps without renumbering the walk", () => {
  render(<ProcessGates drafter={null} evidence={{
    steps: [
      { lane: "Clerk", path: "Main", step: "Start" },
      { lane: "Lead", path: "Main", step: "Read", phase: "Review" },
      { lane: "Clerk", path: "Main", step: "Check" },
      { lane: "Lead", path: "Main", step: "File", phase: "Finish" },
    ],
    noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [], fields: [],
  }} />);
  const diagram = within(screen.getByRole("region", { name: "Process diagram" }));
  expect(diagram.getAllByRole("link").map(link => [
    link.style.gridRow, link.style.gridColumn, link.getAttribute("aria-label"), link.getAttribute("href"),
  ])).toEqual([
    ["1", "3 / span 2", "Phase 1, Review", "#phase-1"],
    ["1", "5 / span 1", "Phase 2, Finish", "#phase-2"],
    ["2", "2", "Step 1, Clerk", "#step-1"],
    ["3", "3", "Step 2, Lead", "#step-2"],
    ["2", "4", "Step 3, Clerk", "#step-3"],
    ["3", "5", "Step 4, Lead", "#step-4"],
  ]);
  for (const [id, name] of [["phase-1", "Phase 1 · Review"], ["phase-2", "Phase 2 · Finish"]] as const)
    expect(screen.getByRole("heading", { name }).parentElement?.id).toBe(id);
  const ids = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem").map(row => row.id);
  expect(ids("Recorded steps")).toEqual(["step-1"]);
  expect(ids("Phase 1 steps")).toEqual(["step-2", "step-3"]);
  expect(ids("Phase 2 steps")).toEqual(["step-4"]);
});

it("keeps phase starts in place when moving steps and transfers a removed start", async () => {
  const save = vi.fn(async () => "");
  const row = (step: string, phase = "") => ({ step, phase, path: "Main", lane: "Clerk" });
  render(<ProcessEditor save={save} initial={{
    steps: [row("a", "Prepare"), row("b"), row("c"), row("d")],
    noExceptions: true, exceptions: [], noHandoffs: true, handoffs: [], fields: [],
  }} />);
  fireEvent.change(screen.getByLabelText("Phase that starts at step 3"), { target: { value: "Finish" } });
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Move step 3 up");
  click("Save evidence");
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    steps: [row("a", "Prepare"), row("c"), row("b", "Finish"), row("d")],
  }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Remove step 3" }).hasAttribute("disabled")).toBe(false));
  click("Remove step 3");
  click("Save evidence");
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    steps: [row("a", "Prepare"), row("c"), row("d", "Finish")],
  }));
});

it("opens and focuses the saved map again after the reader closes it", () => {
  const view = {
    stage: 2, state: "active", baseline: { version: {}, gaps: [] },
    record: { revision: 1, corrections: [], evidence: {
      steps: [], exceptions: [], handoffs: [], fields: Array.from({ length: 11 }, (_, i) => ({
        name: "Item " + i, location: "Shelf", source: "List", sensitive: false, handling: "Keep",
      })),
    } },
  } as unknown as Parameters<typeof CurrentProcessPage>[0]["view"];
  render(<CurrentProcessPage view={view} params={{ initiative: "sample", release: "first" }} submit={vi.fn()} saveBaseline={vi.fn()} />);
  const jump = screen.getByRole("link", { name: "Data map, 11 fields" });
  const fold = screen.getByText("11 fields, 0 sensitive").closest("details");
  const map = screen.getByRole("region", { name: "Data map" });
  expect(jump.getAttribute("href")).toBe("#data-map");
  expect(map.id).toBe("data-map");
  for (let i = 0; i < 2; i++) {
    fireEvent.click(jump);
    expect(document.activeElement).toBe(map);
    expect(fold?.open).toBe(true);
    expect(screen.queryByRole("combobox", { name: "Role" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Flow step" })).toBeNull();
    fireEvent.click(screen.getByText("11 fields, 0 sensitive"));
    expect(fold?.open).toBe(false);
  }
});

it("combines role, flow step, search, sensitivity and short handling labels", () => {
  const note = "Keep. Review before release";
  const long = "x".repeat(49);
  const map = (length: number) => <ProcessGates drafter={null} evidence={{
    steps: [], exceptions: [], handoffs: [], noExceptions: true, noHandoffs: true,
    fields: Array.from({ length }, (_, i) => ({
      name: "Item " + i, location: "Shelf", source: i ? "List" : "Ledger", sensitive: i < 6,
      role: i === 2 ? "" : i === 3 ? "Lead" : "Clerk", flowStep: i === 4 ? "Step 1" : "Step 2",
      handling: i === 9 ? long : i === 10 ? note : i === 5 ? "Drop" : i ? "Keep." : "Keep",
    })),
  }} />;
  const { rerender } = render(map(1));
  screen.getByText("Clerk");
  screen.getByText("Step 2");
  expect(screen.queryByRole("combobox")).toBeNull();
  rerender(map(11));
  fireEvent.click(screen.getByText("11 fields, 6 sensitive"));
  screen.getByText(note);
  screen.getByText(long);
  expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual(["All 11", "Sensitive 6", "Keep 8", "Drop 1"]);
  const role = screen.getByRole("combobox", { name: "Role" });
  expect(within(role).getAllByRole("option").map(o => o.textContent)).toEqual(["All roles", "Clerk", "Lead", "Not recorded"]);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "clerk step 2" } });
  screen.getByText("Showing 8 of 11");
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.change(role, { target: { value: "Clerk" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Flow step" }), { target: { value: "Step 2" } });
  fireEvent.click(screen.getByRole("button", { name: "Sensitive 6" }));
  fireEvent.click(screen.getByRole("button", { name: "Keep 8" }));
  screen.getByText("Showing 2 of 11");
  fireEvent.change(search, { target: { value: "Ledger" } });
  screen.getByText("Showing 1 of 11");
  screen.getByText("Item 0");
});
