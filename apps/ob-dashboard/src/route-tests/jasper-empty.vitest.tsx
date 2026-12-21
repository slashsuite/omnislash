// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Steering } from "../routes/projects/steering.tsx";

vi.mock("../server/jasper/steering.ts", () => ({}));
afterEach(cleanup);

it("keeps Test navigation and visible previews when another read fails", () => {
  const data = { workspace: "test" as const, total: 0, showing: "showing 0 of 0", rows: [],
    preview: { unavailable: true, links: [{ id: "example/R1", title: "Stock" }] } };
  const { rerender } = render(<Steering data={data} />);
  screen.getByRole("columnheader", { name: "Decision" });
  screen.getByText("Some previews are unavailable.");
  expect(screen.getByRole("link", { name: /Stock/ }).getAttribute("href")).toBe("/projects/releases/example/R1");
  expect(screen.getByRole("link", { name: "Back to Projects" }).getAttribute("href")).toBe("/projects/test");
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<Steering data={null} />);
  screen.getByText("Steering unavailable.");
  expect(screen.queryByRole("link")).toBeNull();
});
