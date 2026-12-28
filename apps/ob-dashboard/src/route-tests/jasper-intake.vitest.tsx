// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "../routes/projects/releases.$initiative.$release.intake.tsx";
import { RequestForm } from "../routes/projects/requests.new.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useRouter: () => ({ invalidate: vi.fn() }),
  useNavigate: () => vi.fn(),
}));
const save = vi.hoisted(() => vi.fn());
const review = vi.hoisted(() => vi.fn());
vi.mock("../server/jasper/intake.ts", () => ({ saveJasperRequest: save, reviewJasperIntake: review }));

const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Page.preload?.();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("marks passed and pending Intake checks", () => {
  vi.spyOn(Route, "useParams").mockReturnValue({ initiative: "Example", release: "R1" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    initiative: { key: "Example", title: "Claims" }, release: { stage: 1, seq: 1 }, stages: { 1: "Intake" },
    checkContext: { names: { PM: "Sam Jones" } },
    checks: [true, false].map(pass => ({ id: pass ? "budget" : "overlap", label: String(pass), pass, gaps: [] })),
  } as never);
  render(<Page />);
  expect(screen.getByText("Passed").dataset.status).toBe("ok");
  expect(screen.getByText("Pending").dataset.status).toBe("wait");
  expect(screen.getByText("1 check open: PM 1")).toBeTruthy();
  expect(screen.getAllByText(/^Waiting on:/).map(node => node.textContent)).toEqual(["Waiting on: Sam Jones (PM)"]);
  expect(screen.queryByText("Record the discovery budget.")).toBeNull();
});

const requestReview = {
  initiative: { key: "Example", title: "Claims" },
  release: { id: "Example/R1", stage: 1, seq: 1, state: "active" },
  workspace: "test",
  request: { revision: 2, problem: "Delays", who_today: "Clerks", volume: "Daily", success: "Faster", safe_example: "Sample" },
  history: [{ revision: 1, outcome: "send_back", signer: "Reviewer", signed_at: "2026-12-20", reason: "Add an example." }],
};

it("keeps held requests with the IO and explains where to ask about the hold", () => {
  vi.spyOn(Route, "useParams").mockReturnValue({ initiative: "Example", release: "R1" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    ...requestReview, decisions: [],
    hold: true, checks: [{ id: "sensitive", label: "Sensitive data", pass: false, gaps: [] }],
  } as never);
  render(<Page />);
  expect(screen.getByRole("alert").textContent).toBe("Text on this release is held for review. No page can release this hold yet. Ask an administrator.");
  expect(screen.getByText("1 check open: IO 1")).toBeTruthy();
  expect(screen.getByText("Waiting on: IO")).toBeTruthy();
  expect(screen.getByText("Version 1 · Send back")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start discovery" })).toBeNull();
});

it("explains undecided overlap matches without blocking discovery or relabelling decided matches", async () => {
  const params = { initiative: "Example", release: "R1" };
  vi.spyOn(Route, "useParams").mockReturnValue(params);
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    ...requestReview, hold: false, decisions: ["start_discovery"],
    checks: ["sensitive", "overlap", "budget", "discovery"].map(id => ({ id, label: id, pass: true, gaps: [] })),
    checker: "Reviewer",
    overlap: { id: 1, checked_on: "2026-12-21", due_on: "2026-12-28", matches: [
      { id: 1, kind: "project", target: "Example Two", note: "Related request", decision: null },
      { id: 2, kind: "capability", target: "Inventory", note: "Reviewed", decision: "different" },
    ] },
  } as never);
  review.mockResolvedValueOnce({ saved: true });
  render(<Page />);
  expect(screen.getByText("project Example Two · Related request · Not decided. No page can record this decision yet. It does not stop Start discovery.")).toBeTruthy();
  expect(screen.getByText("capability Inventory · Reviewed (different)")).toBeTruthy();
  const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start discovery" });
  expect(start.disabled).toBe(false);
  await act(async () => { fireEvent.click(start); });
  expect(review).toHaveBeenCalledWith({ data: { ...params, workspace: "test", revision: 2,
    action: { type: "start_discovery", reason: "" } } });
});

const edit = {
  initiative: "Example", release: "R1", revision: 3,
  fields: { title: "Claims", business: "Sales", problem: "**Old**", whoToday: "Sam",
    volume: "Daily", timePerItem: "", success: "Faster", safeExample: "Sample" },
};

it("submits the discovery budget from the Intake review button", async () => {
  const params = { initiative: edit.initiative, release: edit.release };
  vi.spyOn(Route, "useParams").mockReturnValue(params);
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    initiative: { key: edit.initiative }, release: { stage: 1, seq: 1 }, workspace: "test",
    request: { ...edit.fields, revision: edit.revision, who_today: "Team", safe_example: "Sample" },
    canBudget: true, checks: [], decisions: [], history: [],
  } as never);
  review.mockResolvedValueOnce({ error: "Stale budget" });
  render(<Page />);
  fireEvent.change(screen.getByLabelText("Discovery budget"), { target: { value: "Two days" } });
  fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
  await screen.findByText("Stale budget");
  expect(review).toHaveBeenCalledWith({ data: { ...params, workspace: "test", revision: edit.revision,
    action: { type: "budget", value: "Two days" } } });
});

it("keeps the untrimmed draft through previews and save errors until Cancel", async () => {
  const onClose = vi.fn();
  save.mockResolvedValueOnce({ error: "Stale version" })
    .mockImplementationOnce(async ({ data }) => { throw new Error(data.fields.problem); });
  render(<RequestForm workspace="test" edit={edit} onClose={onClose} />);
  const answer = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /What goes wrong/ });
  const toggle = screen.getByRole("button", { name: /Preview problem/ });
  fireEvent.change(answer, { target: { value: "  " } });
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Hide preview problem", expanded: true })).toBe(toggle);
  expect(screen.getByText("Nothing to preview")).toBeTruthy();
  const draft = "  [safe](https://example.test) [unsafe](javascript:alert)  ";
  fireEvent.change(answer, { target: { value: draft } });
  for (const name of ["safe", "unsafe"]) {
    expect(fireEvent.click(screen.getByText(name))).toBe(false);
  }
  fireEvent.click(toggle);
  expect(save).not.toHaveBeenCalled();
  const submit = screen.getByRole("button", { name: "Save" });
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).textContent).toBe("Stale version");
  expect(save).toHaveBeenCalledWith({ data: { ...edit, fields: { ...edit.fields, problem: draft.trim() } } });
  fireEvent.click(submit);
  expect((await screen.findByRole("alert")).textContent).toBe("Could not confirm the save. Check your connection.");
  expect(answer.value).toBe(draft);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledTimes(2);
});

it.each([true, false])("links POPIA when discovery passes = %s", pass => {
  vi.spyOn(Route, "useParams").mockReturnValue({ initiative: "TEST-1", release: "R1" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    initiative: { key: "TEST-1" }, release: { stage: 1, seq: 1 }, workspace: "test",
    request: { ...edit.fields, revision: 1, who_today: "Team", safe_example: "Sample" },
    checks: [{ id: "discovery", label: "Discovery POPIA", pass, gaps: [] }], decisions: ["start_discovery"], history: [],
  } as never);
  render(<Page />);
  expect(screen.getByRole("link", { name: "Open POPIA items" }).getAttribute("href")).toBe("/projects/releases/TEST-1/R1/popia");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start discovery" }).disabled).toBe(!pass);
  expect(!!screen.queryByText("Start discovery opens when all four checks pass.")).toBe(!pass);
});
