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
    checks: [true, false].map(pass => ({ id: String(pass), label: String(pass), pass, gaps: [] })),
  } as never);
  render(<Page />);
  expect(screen.getByText("Passed").dataset.status).toBe("ok");
  expect(screen.getByText("Pending").dataset.status).toBe("wait");
});
