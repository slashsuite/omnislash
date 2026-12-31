// Route component tests (happy-dom). Named *.vitest.tsx so the repo-root `bun test` never matches them.
// @vitest-environment happy-dom
// The Scoping page: freeze requires confirmation, each failing check shows its gaps, the coverage draft label
// follows the coverage state, and scope shows its counts.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ScopingPage } from "../components/jasper/ScopingPage.tsx";
import { MeasureEditor } from "../components/jasper/MeasureEditor.tsx";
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
  decisions: [], signoffs: [], actions: [], risks: [],
  popia: [{ key: "POP-1", discovery: true, decision: "cleared" }],
  coverage: "draft",
  checks: Array.from({ length: 13 }, (_, n) => ({ id: "check-" + (n + 1), label: "Check " + (n + 1), pass: false, gaps: ["Gap " + (n + 1)] })),
  ...over,
});

describe("ScopingPage", () => {
  it("keeps the product privacy version from the first selection across a refresh", async () => {
    const privacy = { revision: 0, version: "first", canEdit: true, reminder: "Product question", answer: null };
    const changes: unknown[] = [];
    const page = (version: string) => <ScopingPage register="requirements"
      view={view({ productPrivacy: { ...privacy, version } })} savePrivacy={async change => {
        changes.push(change);
        return { error: "Reload Scoping" };
      }} />;
    const { rerender } = render(page("first"));
    fireEvent.click(screen.getByRole("radio", { name: "Yes" }));
    expect(screen.getByText("Unsaved answer: Yes")).toBeTruthy();
    rerender(page("second"));
    fireEvent.click(screen.getByRole("radio", { name: "No" }));
    fireEvent.click(screen.getByRole("button", { name: "Save answer" }));
    await screen.findByText("Reload Scoping");
    expect(changes).toEqual([{ version: "first", answer: "no" }]);
  });

  it.each([3, 4])("shows the action and owner alongside %i recorded gaps", count => {
    const gaps = [...Array.from({ length: count }, (_, i) => "Missing " + i), NOT_RECORDED];
    render(<ScopingPage view={view({ checks: [{ id: "check-1", label: "Questions", pass: false, gaps }] })} />);
    expect(screen.queryByText(NOT_RECORDED)).toBeNull();
    expect(screen.queryByText("4 gaps") !== null).toBe(count === 4);
    for (const gap of gaps.slice(0, count)) {
      expect(screen.getByText(gap).closest("details")?.open).toBe(false);
    }
    for (const label of ["Resolve gaps in questions, risks and sources.", "Waiting on: PM"]) {
      expect(screen.getByText(label).closest("details")).toBeNull();
    }
  });

  const ready = { canFreeze: true, latest: 2, missing: [], frozen: false };
  const checks = view().checks.map(c => ({ ...c, pass: true, gaps: [] }));
  it.each([
    [ready, view().checks, "0 of 13 checks pass."],
    [{ ...ready, missing: ["Add a requirement."] }, checks, "Add a requirement."],
    [{ ...ready, canFreeze: false }, checks, "Only the assigned PM can freeze this package."],
    [{ ...ready, canFreeze: false, frozen: true }, checks, "This package is frozen."],
  ] satisfies [NonNullable<ScopingView["freeze"]>, ScopingView["checks"], string][])("explains disabled freeze for %o", (state, results, reason) => {
    render(<ScopingPage freeze={async () => ({ error: null })} view={view({ freeze: state, checks: results })} />);
    const button = screen.getByRole("button", { name: "Freeze the package", description: reason });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("cancels or sends the latest number once and offers reload on failure", async () => {
    const requests: number[] = [];
    let finish!: (response: { error: string }) => void;
    render(<ScopingPage view={view({ checks, freeze: ready })} freeze={latest => {
      requests.push(latest);
      return new Promise(resolve => { finish = resolve; });
    }} />);
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    click("Freeze the package");
    expect(screen.getByText(/Editing stops/)).toBeTruthy();
    click("Cancel");
    expect(requests).toEqual([]);
    click("Freeze the package");
    click("Freeze and send to gate");
    expect((screen.getByRole("button", { name: "Freezing…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(requests).toEqual([2]);
    finish({ error: "Open checks: Evidence." });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Open checks: Evidence.");
    expect(within(alert).getByRole("button", { name: "Reload Scoping" })).toBeTruthy();
  });

  it("shows every gap of each failing check", () => {
    const { container } = render(<ScopingPage view={view()} />);
    for (let n = 1; n <= 13; n++) {
      const item = container.querySelector(`[data-check="check-${n}"]`) as HTMLElement;
      expect(within(item).getByText("Pending").dataset.status).toBe("wait");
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

  it("shows requirement coverage only when there are requirements to assess", () => {
    render(<ScopingPage register="requirements" view={view({ coverage: "complete", requirements: [] })} />);
    expect(screen.getByText("No entries yet")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Requirements" })).queryByText(/complete/i)).toBeNull();
    cleanup();
    render(<ScopingPage register="requirements" view={view()} />);
    expect(screen.getByText("Draft coverage").dataset.status).toBe("wait");
    cleanup();
    render(<ScopingPage register="requirements" view={view({ coverage: "complete" })} />);
    expect(screen.getByText("Coverage complete").dataset.status).toBe("ok");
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
  render(<ScopingPage register="scope" view={view()} editor={{ records: [{ id: "1", key: "S1", kind: "scope", revision: 1, title: "First area", fields: { scope_state: "out" } }],
    save: async () => { saves++; return { error: "Record changed", stale: true }; },
    reload: async () => { reloads++; } }} />);
  fireEvent.click(screen.getByRole("button", { name: /First area/ }));
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  edit();
  expect(document.activeElement).toBe(screen.getByLabelText("Title"));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  expect(saves).toBe(0);
  edit();
  fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Status"), { target: { value: "in" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Record changed");
  fireEvent.click(screen.getByRole("button", { name: "Reload Scoping" }));
  expect(reloads).toBe(1);
});

it("keeps the draft revision across a background refresh and reports a pending save", async () => {
  let revision: number | undefined;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const page = (version: number) => <ScopingPage register="questions" view={view()} editor={{
    records: [{ id: "1", key: "Q1", kind: "question", revision: version, title: "Which day?", fields: { blocking: true } }],
    save: async change => { revision = change.expect; await pending; return {}; },
    reload: async () => {},
  }} />;
  const { rerender } = render(page(1));
  fireEvent.click(screen.getByRole("button", { name: /Open point/ }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  rerender(page(2));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(revision).toBe(1);
  expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
  finish();
  expect(await screen.findByRole("button", { name: /Open point/ })).toBeTruthy();
});

it("does not silently clear an unavailable scope link during a title edit", async () => {
  let scope: unknown;
  render(<ScopingPage register="requirements" view={view()} editor={{
    records: [{ id: "1", key: "F1", kind: "requirement", revision: 1, title: "First need", fields: { scope: "S9", priority: "must" } }],
    save: async change => { scope = change.fields.scope; return { error: "Choose a linked record from this release." }; },
    reload: async () => {},
  }} />);
  fireEvent.click(screen.getByRole("button", { name: /First need/ }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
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
  screen.getByText("No measure definition yet");
  expect(screen.queryByText(/^Not set:/)).toBeNull();
  expect(screen.queryByRole("button", { name: /^Sign as/ })).toBeNull();
  const edit = screen.getByRole("button", { name: "Add definition" });
  fireEvent.click(edit);
  const register = screen.getByLabelText("Register") as HTMLInputElement;
  fireEvent.change(register, { target: { value: "Orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Save definition" }));
  await screen.findByText("Stale version");
  expect(register.value).toBe("Orders");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Add definition" }));
  expect((screen.getByLabelText("Register") as HTMLInputElement).value).toBe("");
});

const signReason = "Complete every measure and limit before you sign.";
const holdMessage = "Text on this release is held for review. No page can release this hold yet. Ask an administrator.";
const definition = {
  register: "Orders", countRule: "Count shipments", sample: "Dispatch team", savingsFormula: "Minutes saved",
  exclusions: [], qualityLimits: [], measures: [{ key: "Shipments", unit: "orders" }],
  pmSigned: false, ownerSigned: false,
};
const incompleteMeasure: NonNullable<ScopingView["measure"]> = {
  definition, revision: 2, pm: null, owner: null, hold: false, frozen: false,
  gaps: ["Shipments needs a numeric limit"], complete: false,
};

it.each([
  { role: "PM", pm: true, owner: false, names: ["Sign as PM"] },
  { role: "owner", pm: false, owner: true, names: ["Sign as business owner"] },
  { role: "Solo", pm: true, owner: true, names: ["Sign as PM", "Sign as business owner"] },
])("explains each incomplete signature control for $role", ({ pm, owner, names }) => {
  const measures = { pm, owner, save: async () => {} };
  render(<ScopingPage section="measures" view={view({ measure: incompleteMeasure })} measures={measures} />);
  expect(screen.getAllByRole("button", { name: /^Sign as/ })).toHaveLength(names.length);
  const ids = names.map(name => {
    const sign = screen.getByRole<HTMLButtonElement>("button", { name, description: signReason });
    expect(sign.disabled).toBe(true);
    return sign.getAttribute("aria-describedby");
  });
  expect(new Set(ids).size).toBe(names.length);
  expect(screen.getAllByText(signReason)).toHaveLength(names.length);
});

it("keeps signature descriptions unique across editors", () => {
  const actions = { pm: true, owner: true, save: async () => {} };
  render(<>
    <MeasureEditor record={incompleteMeasure} actions={actions} active />
    <MeasureEditor record={incompleteMeasure} actions={actions} active />
  </>);
  const signatures = screen.getAllByRole("button", { name: /^Sign as/, description: signReason });
  expect(signatures).toHaveLength(4);
  expect(new Set(signatures.map(sign => sign.getAttribute("aria-describedby"))).size).toBe(4);
});

it("keeps complete, pending and signed controls distinct", async () => {
  const limit = { op: ">=" as const, value: 10 };
  const day = { success: limit, failure: { op: "<" as const, value: 10 } };
  const complete = { ...incompleteMeasure, complete: true, gaps: ["PM and owner must sign"],
    definition: { ...definition, measures: [{ ...definition.measures[0]!, day30: day, day90: day }] } };
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const measures = { pm: true, owner: true, save: () => pending };
  const page = (measure: typeof incompleteMeasure) =>
    <ScopingPage section="measures" view={view({ measure })} measures={measures} />;
  const { rerender } = render(page(complete));
  const pm = screen.getByRole<HTMLButtonElement>("button", { name: "Sign as PM" });
  const owner = screen.getByRole<HTMLButtonElement>("button", { name: "Sign as business owner" });
  expect(pm.disabled).toBe(false);
  expect(owner.disabled).toBe(false);
  fireEvent.click(pm);
  expect(pm.closest("fieldset")?.disabled).toBe(true);
  expect(owner.closest("fieldset")?.disabled).toBe(true);
  expect(screen.queryByText(signReason)).toBeNull();
  finish();
  await waitFor(() => expect(owner.closest("fieldset")?.disabled).toBe(false));
  rerender(page({ ...complete, definition: { ...complete.definition, pmSigned: true },
    pm: { name: "PM", at: "2026-12-20" } }));
  expect(screen.queryByRole("button", { name: "Sign as PM" })).toBeNull();
  expect(owner.getAttribute("aria-describedby")).toBeNull();
  expect(screen.queryByText(signReason)).toBeNull();
});

it.each([
  { label: "with a definition", record: incompleteMeasure },
  { label: "without a definition", record: { ...incompleteMeasure, revision: 0, definition: null } },
])("explains a held measure record $label", ({ record }) => {
  const measures = { pm: true, owner: true, save: async () => {} };
  render(<ScopingPage section="measures" view={view({ measure: { ...record, hold: true } })} measures={measures} />);
  expect(screen.getByText(holdMessage)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^(Sign as|Add definition|Edit definition|Edit limits)/ })).toBeNull();
  expect(screen.queryByText(signReason)).toBeNull();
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
    ["readiness", "Readiness 0/13", ""], ["scope", "Scope 3", "scope item"], ["requirements", "Requirements 1", "requirement"],
    ["acceptance", "Acceptance 1", "acceptance criterion"], ["questions", "Questions 1", "question"],
    ["decisions", "Decisions 0", "decision"], ["signoffs", "Sign-off 0", "sign-off condition"],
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
      if (register === "scope") {
        expect(within(screen.getByRole("group", { name: "New scope item" })).getByLabelText("Status")).toBeTruthy();
        expect(screen.queryByLabelText("Owner")).toBeNull();
        expect(screen.queryByLabelText("Due")).toBeNull();
      }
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

it("protects an unfinished requirement across register changes", () => {
  const editor = { records: [], save: async () => ({}), reload: async () => {} };
  const page = <ScopingPage register="requirements" view={view()} editor={editor} />;
  const { rerender } = render(page);
  fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Keep this" } });
  rerender(<ScopingPage register="risks" view={view()} editor={editor} />);
  expect(screen.getByText(/Resume your draft in Requirements/)).toBeTruthy();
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


it("hides an undated passed check’s date line for readers and the PM", () => {
  const check = { id: "check-1", label: "Check 1", pass: true, gaps: [] };
  const deadlines = {
    initiative: "Example", release: "R1", workspace: "live", area: "scoping", editable: false,
    rows: { "check-1": { revision: 0, due_on: null, overdue: false } },
  } as const;
  const data = view({ checks: [check] });
  const { rerender } = render(<ScopingPage view={{ ...data, deadlines }} />);
  expect(screen.queryByText("No due date")).toBeNull();
  rerender(<ScopingPage view={{ ...data, deadlines: { ...deadlines, editable: true } }} />);
  expect(screen.queryByText("Set due date")).toBeNull();
});

it("links a check only to the place its own gaps point to", () => {
  const cases = [
    ["check-1", "Q1 unresolved", "questions"], ["check-1", "R1 unresolved", "risks"],
    ["check-1", "Q10 unresolved", null], ["check-2", "", "scope"], ["check-3", "", "acceptance"],
    ["check-3", "No requirements", "requirements"], ["check-9", "Missing fallback owner", null],
    ["check-4", "", "requirements"], ["check-5", "", "measures"], ["check-9", "", "plans"],
    ["check-10", "", "conditions"], ["overlap", "", "overlap"], ["cost", "", "cost"],
    ["check-6", "", null], ["check-7", "", null], ["check-8", "", null], ["recheck", "", null],
  ] as const;
  for (const [id, gap, target] of cases) {
    const visits: string[] = [];
    const go = (next: string) => visits.push(next);
    const data = view({
      checks: [{ id, label: "Example check", pass: false, gaps: [gap || "Missing evidence"] }],
      risks: [{ key: "R1", title: "Delay", open: true, blocking: true }],
      measure: { definition: null, revision: 0, pm: null, owner: null, hold: false, frozen: false, gaps: [], complete: false },
      cost: { revision: 0, estimate: null, canEdit: false },
      conditions: { revision: 0, current: false, available: true, rows: [], canEdit: false },
      plans: { fallback: null, incident: null, fallbackRevision: 0, incidentRevision: 0, canEdit: false },
      overlap: { today: "2026-12-21", expected: 0, fingerprint: "", canEdit: false,
        scopeChangedOn: "2026-12-21", dueOn: null, checkedOn: null, reason: "Review needed" },
    });
    render(<ScopingPage view={data} onRegister={go} onSection={go} />);
    const link = within(screen.getByRole("listitem")).queryByRole("button");
    if (target) {
      fireEvent.click(link!);
      expect(visits).toEqual([target]);
    } else expect(link).toBeNull();
    cleanup();
  }
});

it("groups a long gap list by what is missing", () => {
  const gaps = ["F1 has no owner", "F2 has no owner", "F4 has no owner", "Missing evidence"];
  for (const count of [3, 4]) {
    render(<ScopingPage view={view({ checks: [{ id: "check-4", label: "Coverage", pass: false, gaps: gaps.slice(0, count) }] })} />);
    const summary = screen.getByText(count + " gaps");
    expect(summary.closest("details")?.open).toBe(false);
    fireEvent.click(summary);
    for (const line of count === 3 ? gaps.slice(0, 3) : ["Has no owner (3): F1, F2, F4", "Missing evidence"]) {
      expect(screen.getByText(line)).toBeTruthy();
    }
    cleanup();
  }
});

it("falls back to Checks when the requested Plans tab is unavailable", () => {
  render(<ScopingPage section="plans" view={view()} />);
  expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Checks");
});

it("searches requirement statuses and filters by priority independently", () => {
  render(<ScopingPage register="requirements" view={view({ requirements: [
    { key: "F1", title: "Send receipt", priority: "must", state: "to_confirm" },
    { key: "F2", title: "Save draft", priority: "could", state: "confirmed" },
    { key: "F3", title: "Print receipt", priority: "could", state: "proposed" },
  ] })} />);
  const priority = screen.getByRole("combobox", { name: "Priority" });
  expect(within(priority).getAllByRole("option").map(x => x.textContent)).toEqual(["Any priority", "Must", "Could"]);
  screen.getByRole("button", { name: /Save draft.*Could.*Confirmed/ });
  screen.getByRole("button", { name: /Print receipt.*Could.*Proposed/ });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "to confirm" } });
  screen.getByText(/Showing 1 of 3/);
  const result = screen.getByRole("button", { name: /Send receipt.*Must.*To confirm/ });
  fireEvent.click(result);
  within(screen.getByRole("dialog")).getByText("To confirm");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.change(priority, { target: { value: "Could" } });
  screen.getByText("No matching records.");
});

it("shows recorded decision outcomes and searches their text", () => {
  render(<ScopingPage register="decisions" view={view({ decisions: [
    { key: "D1", title: "Format", open: false, outcome: "Use plain text" },
    { key: "D2", title: "Delivery", open: true },
  ] })} />);
  screen.getByRole("button", { name: "D2 Delivery" });
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plain text" } });
  screen.getByText("Outcome · Use plain text");
  expect(screen.queryByText("Delivery")).toBeNull();
});

it.each([
  ["scope", "scope", "S4", "Fourth area", "Status", "proposed", ""],
  ["requirements", "requirement", "F1", "First need", "Status", "to_confirm", "confirmed"],
] as const)("submits the selected status for %s", async (register, kind, key, title, label, initial, next) => {
  let saved: unknown;
  const release = view();
  release.scope.push({ key: "S4", title: "Fourth area", scopeState: null, proposed: true });
  release.scopeCounts.total++;
  release.requirements[0]!.state = "to_confirm";
  render(<ScopingPage register={register} view={release} editor={{
    records: [{ id: "1", key, kind, revision: 1, title, fields: { scope_state: initial } }],
    save: async change => { saved = change.fields; return { error: "Test reply" }; },
    reload: async () => {},
  }} />);
  if (kind === "scope") {
    screen.getByRole("button", { name: /Third area.*To decide/ });
    screen.getByRole("button", { name: /Fourth area.*Proposed/ });
  }
  fireEvent.click(screen.getByRole("button", { name: new RegExp(title) }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const select = within(screen.getByRole("dialog")).getByLabelText(label);
  expect((select as HTMLSelectElement).value).toBe(initial);
  fireEvent.change(select, { target: { value: next } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByRole("alert");
  expect(saved).toMatchObject({ scope_state: next });
});

it("starts with open questions for one owner and clears both filters", () => {
  const data = view({ questions: [
    { key: "Q1", title: "Shared", owner: "Sam, Ana", blocking: true, open: true },
    { key: "Q2", title: "Answered", owner: "Ana", blocking: false, open: false },
    { key: "Q3", title: "Which branch?", owner: ",", blocking: false, open: true },
  ] });
  const page = (owner: string) => <ScopingPage view={data} register="questions" owner={owner} />;
  const { rerender } = render(page("Ana"));
  const value = (name: string) => (screen.getByRole("combobox", { name }) as HTMLSelectElement).value;
  expect(value("Owner")).toBe("+Ana");
  expect(value("Status")).toBe("Open");
  expect(screen.getByText("Sam, Ana")).toBeTruthy();
  expect(screen.queryByText("Answered")).toBeNull();
  expect(screen.queryByText("Which branch?")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(value("Owner")).toBe("");
  expect(value("Status")).toBe("");
  expect(screen.getByText("Answered")).toBeTruthy();
  rerender(page("-"));
  expect(screen.getByText("Which branch?")).toBeTruthy();
  expect(screen.queryByText("Shared")).toBeNull();
  rerender(page("Unknown"));
  expect(value("Owner")).toBe("");
  expect(screen.getByText("Showing 2 of 3")).toBeTruthy();
});

it("shows the dated refusal as plain text until the next freeze", () => {
  const returned = { date: "2026-12-28T12:00:00Z", reason: "Review <dates>" };
  const page = render(<ScopingPage view={view({ returned })} />);
  expect(screen.getByText(/Returned from the Scoped gate/).textContent).toBe("Returned from the Scoped gate on 2026-12-28: Review <dates>");
  page.rerender(<ScopingPage view={view()} />);
  expect(screen.queryByText(/Returned from the Scoped gate/)).toBeNull();
});

it("counts an empty question and risk register as passed without asking for action", () => {
  render(<ScopingPage view={view({ questions: [], risks: [], checks: [{ id: "check-1", label: "Questions", pass: true, gaps: [] }] })} />);
  expect(screen.getByText("None recorded").dataset.status).toBe("ok");
  screen.getByText("No questions or risks are recorded.");
  screen.getByText("0 checks open");
});
