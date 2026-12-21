// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReleaseActivity } from "../components/jasper/ReleaseActivity.tsx";
import { getReleaseActivity } from "../server/jasper/release-activity.ts";

vi.mock("../server/jasper/release-activity.ts", () => ({ getReleaseActivity: vi.fn() }));
afterEach(cleanup);

const params = { initiative: "TEST-1", release: "R1" };
const ts = "2026-12-21T11:03:00.000Z";
const cursor = { ts, id: 20 };
const first = { label: "Plan signed", ts, actor: "Sam Lee" };

it("appends earlier activity across empty batches and stops at the end", async () => {
  vi.mocked(getReleaseActivity).mockResolvedValueOnce({ kind: "ok", rows: [first], cursor: { ts, id: 8 } })
    .mockResolvedValueOnce({ kind: "ok", rows: [{ ...first, label: "Package frozen" }], cursor: null });
  render(<ReleaseActivity {...params} data={{ kind: "ok", rows: [], cursor }} />);
  const earlier = screen.getByRole("button", { name: "Earlier activity" });
  fireEvent.click(earlier);
  await screen.findByText("Plan signed");
  expect(getReleaseActivity).toHaveBeenCalledWith({ data: { ...params, older: cursor } });
  expect(screen.getByText("2026-12-21 11:03:00 UTC")).toBeTruthy();
  fireEvent.click(earlier);
  await screen.findByText("Package frozen");
  expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual([
    expect.stringContaining("Plan signed"), expect.stringContaining("Package frozen"),
  ]);
  expect(screen.queryByRole("button")).toBeNull();
});

it("distinguishes an empty release from denied access and directs staff back to Overview", () => {
  const { unmount } = render(<ReleaseActivity {...params} data={{ kind: "ok", rows: [], cursor: null }} />);
  expect(screen.getByText("No recorded activity for this release.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Back to Overview" }).getAttribute("href")).toBe("/projects/releases/TEST-1/R1");
  unmount();
  render(<ReleaseActivity {...params} data={{ kind: "none" }} />);
  expect(screen.getByText("Release unavailable.")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
