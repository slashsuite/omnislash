// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReleaseActivity } from "../components/jasper/ReleaseActivity.tsx";
import { getReleaseActivity } from "../server/jasper/release-activity.ts";

vi.mock("../server/jasper/release-activity.ts", () => ({ getReleaseActivity: vi.fn() }));
afterEach(cleanup);

const params = { initiative: "TEST-1", release: "R1" };
const ts = "2026-12-05T11:03:00.000Z";
const cursor = 20;
const first = { label: "Plan signed", ts, actor: "Sam Lee" };

it("appends earlier activity across empty batches and stops at the end", async () => {
  vi.mocked(getReleaseActivity).mockResolvedValueOnce({ kind: "ok", rows: [first], cursor: 8 })
    .mockResolvedValueOnce({ kind: "ok", rows: [{ ...first, label: "Package frozen" }], cursor: null });
  render(<ReleaseActivity {...params} data={{ kind: "ok", rows: [], cursor }} />);
  const earlier = screen.getByRole("button", { name: "Earlier activity" });
  fireEvent.click(earlier);
  await screen.findByText("Plan signed");
  expect(getReleaseActivity).toHaveBeenCalledWith({ data: { ...params, older: cursor } });
  expect(screen.getByText("5 Dec 2026, 13:03").getAttribute("datetime")).toBe(ts);
  fireEvent.click(earlier);
  await screen.findByText("Package frozen");
  expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual([
    expect.stringContaining("Plan signed"), expect.stringContaining("Package frozen"),
  ]);
  expect(screen.queryByRole("button")).toBeNull();
});

it("distinguishes an empty release from denied access without duplicating the Overview tab", () => {
  const { unmount } = render(<ReleaseActivity {...params} data={{ kind: "ok", rows: [], cursor: null }} />);
  expect(screen.getByText("No recorded activity for this release.")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Back to Overview" })).toBeNull();
  unmount();
  render(<ReleaseActivity {...params} data={{ kind: "none" }} />);
  expect(screen.getByText("Release unavailable.")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});

it("marks only imported activity and shows its original Johannesburg time", () => {
  const imported = { label: "Comment on Q1", actor: "Staff member", ts: "2026-12-18T13:50:00.000Z", imported: true } as const;
  render(<ReleaseActivity {...params} data={{ kind: "ok", rows: [first, imported], cursor: null }} />);
  const [save, history] = screen.getAllByRole("listitem");
  expect(save?.textContent).not.toContain("Imported from the hub");
  expect(history?.textContent).toContain("Imported from the hub");
  expect(history?.textContent).toContain("18 Dec 2026, 15:50");
});
