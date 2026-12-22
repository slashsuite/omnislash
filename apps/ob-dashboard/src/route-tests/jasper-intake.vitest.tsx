// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

it("marks passed and pending sponsor checks", () => {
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

it("keeps held requests with the IO even without name lookup data", () => {
  vi.spyOn(Route, "useParams").mockReturnValue({ initiative: "Example", release: "R1" });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    initiative: { key: "Example", title: "Claims" }, release: { stage: 1, seq: 1 }, stages: { 1: "Intake" },
    hold: true, checks: [{ id: "sensitive", label: "Sensitive data", pass: false, gaps: [] }],
  } as never);
  render(<Page />);
  expect(screen.getByText("1 check open: IO 1")).toBeTruthy();
  expect(screen.getByText("Waiting on: IO")).toBeTruthy();
});

const edit = {
  initiative: "Example", release: "R1", revision: 3,
  fields: { title: "Claims", business: "Sales", problem: "**Old**", whoToday: "Sam",
    volume: "Daily", timePerItem: "", success: "Faster", safeExample: "Sample" },
};

it("submits the discovery budget from the sponsor review button", async () => {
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
  save.mockResolvedValueOnce({ error: "Stale version" }).mockRejectedValueOnce(new Error());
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
  expect(await screen.findByText(/Could not confirm/)).toBeTruthy();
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
  expect(!!screen.queryByText("Start discovery opens when all five checks pass.")).toBe(!pass);
});
