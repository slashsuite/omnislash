// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "../routes/projects/releases.$initiative.$release.intake.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useRouter: () => ({}),
}));
vi.mock("../server/jasper/intake.ts", () => ({}));
vi.mock("../routes/projects/requests.new.tsx", () => ({}));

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
