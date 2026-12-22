// Route component tests (happy-dom). Named *.vitest.tsx so the repo-root `bun test` never matches them.
// @vitest-environment happy-dom
// The Scoping page: the freeze button stays closed, each failing check shows its gaps, the coverage draft label
// follows the coverage state, and scope shows its counts.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import { NOT_RECORDED } from "../../../cli/src/release-facts.ts";
import type { ScopingView } from "../server/jasper/scoping-facts.ts";

afterEach(cleanup);

const view = (over: Partial<ScopingView> = {}): ScopingView => ({
  header: { initiative: "PRJ-14", title: "Claims intake", business: "Example", release: "R1", stage: 3, stageName: "Scoping", state: "active" },
  scope: [
    { key: "S1", title: "First area", scopeState: "in" },
    { key: "S2", title: "Second area", scopeState: "out" },
    { key: "S3", title: "Third area", scopeState: null },
  ],
  scopeCounts: { total: 3, in: 1, out: 1 },
  requirements: [{ key: "F1", title: "First need", priority: "must", scopeKey: "S1", owner: "pm", step: 1 }],
  criteria: [{ key: "AC1", title: "First test", covers: ["F1"] }],
  questions: [{ key: "Q1", title: "Open point", blocking: true, open: true }],
  decisions: [], signoffs: [], risks: [],
  popia: [{ key: "POP-1", discovery: true, decision: "cleared" }],
  coverage: "draft",
  checks: Array.from({ length: 13 }, (_, n) => ({ id: "check-" + (n + 1), label: "Check " + (n + 1), pass: false, gaps: ["Gap " + (n + 1)] })),
  ...over,
});

describe("ScopingPage", () => {
  it.each([3, 4])("shows the action and owner alongside %i recorded gaps", count => {
    const gaps = [...Array.from({ length: count }, (_, i) => "Missing " + i), NOT_RECORDED];
    render(<ScopingPage view={view({ checks: [{ id: "check-1", label: "Questions", pass: false, gaps }] })} />);
    expect(screen.queryByText(NOT_RECORDED)).toBeNull();
    expect(screen.queryByText("4 gaps") !== null).toBe(count === 4);
    for (const gap of gaps.slice(0, count)) {
      expect(screen.getByText(gap).closest("details")?.open).toBe(count > 3 ? false : undefined);
    }
    for (const label of ["Resolve gaps in questions, risks and sources.", "Waiting on: PM"]) {
      expect(screen.getByText(label).closest("details")).toBeNull();
    }
  });

  it("keeps the freeze button disabled and counts the passing checks", () => {
    render(<ScopingPage view={view()} />);
    expect((screen.getByRole("button", { name: "Freeze the package" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("0 of 13 checks pass. Freezing is not available yet.")).toBeTruthy();
  });

  it("shows every gap of each failing check", () => {
    const { container } = render(<ScopingPage view={view()} />);
    for (let n = 1; n <= 13; n++) {
      const item = container.querySelector(`[data-check="check-${n}"]`) as HTMLElement;
      expect(within(item).getByText("Fail").dataset.status).toBe("hot");
      expect(within(item).getByText("Gap " + n)).toBeTruthy();
    }
  });

  it("distinguishes passing checks from missing records even alongside other gaps", () => {
    render(<ScopingPage view={view({ checks: [
      { id: "one", label: "First", pass: true, gaps: [] },
      { id: "check-8", label: "Second", pass: false, gaps: ["Missing evidence", NOT_RECORDED] },
    ] })} />);
    expect(screen.getByText("Pass").dataset.status).toBe("ok");
    expect(screen.getByText("Not recorded").dataset.status).toBe("todo");
    expect(screen.queryByText(NOT_RECORDED)).toBeNull();
    expect(screen.getByText("Missing evidence")).toBeTruthy();
    expect(screen.getByText("1 check open: PM 1")).toBeTruthy();
    expect(screen.getByText("Waiting on: PM")).toBeTruthy();
  });

  it("shows the Draft label only while coverage is a draft", () => {
    render(<ScopingPage register="requirements" view={view()} />);
    expect(screen.getByText("Draft").dataset.status).toBe("wait");
    cleanup();
    render(<ScopingPage register="requirements" view={view({ coverage: "complete" })} />);
    expect(screen.getByText("Complete").dataset.status).toBe("ok");
  });

  it("shows the scope counts and the showing line", () => {
    const scope = Array.from({ length: 12 }, (_, i) => ({ key: "S" + i, title: "Area " + i, scopeState: null }));
    render(<ScopingPage register="scope" view={view({ scope, scopeCounts: { total: 12, in: 0, out: 0 } })} />);
    expect(screen.queryByRole("combobox", { name: "Owner" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "aREA 11" } });
    expect(screen.getByText(/0 In · 0 Out · Showing 1 of 12/)).toBeTruthy();
    expect(screen.getByText("S11")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scope 12" })).toBeTruthy();
  });

  it("says No release for an unknown release", () => {
    render(<ScopingPage view={null} />);
    expect(screen.getByRole("heading", { name: "No release" })).toBeTruthy();
  });
});

it("lets the PM cancel and reload a stale edit", async () => {
  let saves = 0;
  let reloads = 0;
  render(<ScopingPage view={view()} editor={{ records: [{ id: "1", key: "S1", kind: "scope", revision: 1, title: "First area", fields: { scope_state: "out" } }],
    save: async () => { saves++; return { error: "Record changed", stale: true }; },
    reload: async () => { reloads++; } }} />);
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit record" }));
  edit();
  expect(document.activeElement).toBe(screen.getByLabelText("Scope state"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit record" }));
  expect(saves).toBe(0);
  edit();
  fireEvent.change(screen.getByLabelText("Scope state"), { target: { value: "in" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Record changed");
  fireEvent.click(screen.getByRole("button", { name: "Reload Scoping" }));
  expect(reloads).toBe(1);
});

it("keeps the draft revision across a background refresh and reports a pending save", async () => {
  let revision: number | undefined;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const page = (version: number) => <ScopingPage view={view()} editor={{
    records: [{ id: "1", key: "Q1", kind: "question", revision: version, title: "Which day?", fields: { blocking: true } }],
    save: async change => { revision = change.expect; await pending; return {}; },
    reload: async () => {},
  }} />;
  const { rerender } = render(page(1));
  fireEvent.click(screen.getByRole("button", { name: "Edit record" }));
  rerender(page(2));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(revision).toBe(1);
  expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
  finish();
  expect(await screen.findByRole("button", { name: "Edit record" })).toBeTruthy();
});

it("does not silently clear an unavailable scope link during a title edit", async () => {
  let scope: unknown;
  render(<ScopingPage view={view()} editor={{
    records: [{ id: "1", key: "F1", kind: "requirement", revision: 1, title: "First need", fields: { scope: "S9", priority: "must" } }],
    save: async change => { scope = change.fields.scope; return { error: "Choose a linked record from this release." }; },
    reload: async () => {},
  }} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit record" }));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Updated need" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByRole("alert");
  expect(scope).toBe("S9");
  fireEvent.change(screen.getByRole("combobox", { name: "Scope" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(scope).toBe("");
});

it("keeps an unsuccessful measure edit until the PM cancels", async () => {
  render(
    <ScopingPage
      section="measures"
      view={view({
        measure: {
          definition: null,
          revision: 0,
          pm: null,
          owner: null,
          hold: false,
          frozen: false,
          gaps: ["Missing measure definition"],
          complete: false,
        },
      })}
      measures={{
        pm: true,
        owner: false,
        save: async () => {
          throw new Error("Stale version");
        },
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Team measures" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Freeze readiness" })).toBeNull();
  screen.getByText("Not set: Register, Count rule, Team sample, Savings formula, Exclusions, Quality limits");
  const edit = screen.getByRole("button", { name: "Edit definition" });
  fireEvent.click(edit);
  const register = screen.getByLabelText("Register") as HTMLInputElement;
  fireEvent.change(register, { target: { value: "Orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Save definition" }));
  await screen.findByText("Stale version");
  expect(register.value).toBe("Orders");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
  expect((screen.getByLabelText("Register") as HTMLInputElement).value).toBe("");
});

it("clears the named action and summary count when the last check passes", () => {
  const page = (pass: boolean) => <ScopingPage checkContext={{ names: { Architect: "Jamie Lane" } }}
    view={view({ checks: [{ id: "cost", label: "Cost", pass, gaps: [] }] })} />;
  const { rerender } = render(page(false));
  expect(screen.getByText("Waiting on: Jamie Lane (Architect)")).toBeTruthy();
  expect(screen.getByText("1 check open: Architect 1")).toBeTruthy();
  rerender(page(true));
  expect(screen.getByText("0 checks open")).toBeTruthy();
  expect(screen.queryByText(/^Waiting on:/)).toBeNull();
  expect(screen.queryByText("Record the cost estimate.")).toBeNull();
});

it("marks just the selected register and limits creation to supported PM records", () => {
  const editor = { records: [], save: async () => ({}), reload: async () => {} };
  const { rerender } = render(<ScopingPage view={view()} />);
  for (const [register, name, kind] of [
    ["readiness", "Readiness 0/13", ""], ["scope", "Scope 3", ""], ["requirements", "Requirements 1", "requirement"],
    ["acceptance", "Acceptance 1", "criterion"], ["questions", "Questions 1", "question"],
    ["risks", "Risks 0", "risk"], ["popia", "POPIA 1", ""],
  ] as const) {
    rerender(<ScopingPage register={register} view={view()} />);
    expect(screen.getByRole("button", { pressed: true }).textContent).toBe(name);
    expect(screen.queryByRole("button", { name: "+ Add" })).toBeNull();
    rerender(<ScopingPage register={register} view={view()} editor={editor} />);
    const add = screen.queryByRole("button", { name: "+ Add" });
    if (!kind) expect(add).toBeNull();
    else {
      fireEvent.click(add!);
      expect(screen.getByRole("group", { name: "New " + kind })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Title" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "+ Add" }));
    }
  }
});

it("combines metadata, priority and owner, clears filters and resets on switch", () => {
  const data = view({ requirements: [...view().requirements, { key: "F2", title: "Other", priority: "could" }] });
  const { rerender } = render(<ScopingPage register="requirements" view={data} />);
  const change = (name: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "ac1" } });
  change("Priority", "Must");
  change("Owner", "+pm");
  expect(screen.getByText("Showing 1 of 2")).toBeTruthy();
  change("Owner", "-");
  expect(screen.getByText("No matching records.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByText("Showing 2 of 2")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Other/ }).textContent).toContain("Unassigned");
  change("Priority", "Could");
  expect(screen.queryByText("First need")).toBeNull();
  rerender(<ScopingPage register="risks" view={data} />);
  expect(screen.getByText(/PM records risks/)).toBeTruthy();
  rerender(<ScopingPage register="requirements" view={data} />);
  expect(screen.getByText("Showing 2 of 2")).toBeTruthy();
});

it("shows all questions when the last owner is removed while filtering", () => {
  const unowned = view();
  const owned = view({ questions: [{ ...unowned.questions[0]!, owner: "Dispatch" }] });
  const { rerender } = render(<ScopingPage register="questions" view={owned} />);
  fireEvent.change(screen.getByLabelText("Owner"), { target: { value: "+Dispatch" } });
  rerender(<ScopingPage register="questions" view={unowned} />);
  expect(screen.queryByLabelText("Owner")).toBeNull();
  expect(screen.getByText("Showing 1 of 1 · No owners recorded")).toBeTruthy();
});

it("includes blockers in open and excludes resolved blockers", () => {
  render(<ScopingPage register="questions" view={view({ questions: [
    ...view().questions, { key: "Q2", title: "Resolved", blocking: true, open: false },
    { key: "Q3", title: "Later", blocking: false, open: true },
  ] })} />);
  expect(screen.queryByLabelText("Owner")).toBeNull();
  expect(screen.queryByText(/Unassigned/)).toBeNull();
  for (const [value, count] of [["Open", 2], ["Blocking", 1], ["Closed", 1]]) {
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value } });
    expect(screen.getByText("Showing " + count + " of 3 · No owners recorded")).toBeTruthy();
    expect(!!screen.queryByText("Resolved")).toBe(value === "Closed");
  }
});

it("protects an unfinished general edit across register changes", () => {
  const editor = { records: [], save: async () => ({}), reload: async () => {} };
  const page = <ScopingPage view={view()} editor={editor} />;
  const { rerender } = render(page);
  fireEvent.click(screen.getByRole("button", { name: "Add requirement" }));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Keep this" } });
  rerender(<ScopingPage register="risks" view={view()} editor={editor} />);
  expect(screen.getByText(/Resume your draft in Readiness/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "+ Add" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
  rerender(page);
  expect(screen.getByDisplayValue("Keep this")).toBeTruthy();
});
it("explains each empty register and removes creation controls when edit access ends", () => {
  const empty = view({ scope: [], scopeCounts: { total: 0, in: 0, out: 0 }, requirements: [], criteria: [], questions: [], popia: [] });
  const editor = { records: [], save: async () => ({}), reload: async () => {} };
  const { rerender } = render(<ScopingPage register="requirements" view={empty} editor={editor} />);
  screen.getByRole("button", { name: "+ Add" });
  for (const [register, purpose] of [
    ["requirements", /sets priorities/], ["scope", /includes and excludes/], ["acceptance", /test each requirement/],
    ["questions", /unanswered questions/], ["risks", /records risks/], ["popia", /IO reviews each POPIA item/],
  ] as const) {
    rerender(<ScopingPage register={register} view={empty} />);
    expect(screen.getByText(purpose).textContent).toContain("PM");
    expect(screen.queryByRole("button", { name: "+ Add" })).toBeNull();
  }
});

it("falls back to Checks for missing plans and counts only open release work", () => {
  render(<ScopingPage section="plans" view={view({ risks: [
    { key: "R1", title: "Supply", blocking: false, open: true },
    { key: "R2", title: "Timing", blocking: true, open: false },
  ] })} />);
  expect(screen.getByRole("tab", { name: "Checks", selected: true })).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Release work.*2/ })).toBeTruthy();
});

it("hides an undated passed check’s date line for readers and keeps the PM action", () => {
  const check = { id: "check-1", label: "Check 1", pass: true, gaps: [] };
  const deadlines = {
    initiative: "Example", release: "R1", workspace: "live", area: "scoping", editable: false,
    rows: { "check-1": { revision: 0, due_on: null, overdue: false } },
  } as const;
  const data = view({ checks: [check] });
  const { rerender } = render(<ScopingPage view={{ ...data, deadlines }} />);
  expect(screen.queryByText("No due date")).toBeNull();
  rerender(<ScopingPage view={{ ...data, deadlines: { ...deadlines, editable: true } }} />);
  expect(screen.getByText("Set due date")).toBeTruthy();
});
