// Route component tests (happy-dom). Named *.vitest.tsx so the repo-root `bun test` never matches them; `vitest run` includes them (vite.config.ts).
// @vitest-environment happy-dom
// OS-240: every model on the Models page is a dropdown of the T3 favourites the server sends, a chain is built by
// adding, reordering and removing rows, a stored model that is not a favourite still shows (marked), and a save
// writes the provider-prefixed ids.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saveModels = vi.hoisted(() => vi.fn());
vi.mock("../server/models.ts", () => ({ getModels: vi.fn(), saveModels }));

import { Route } from "../routes/models.tsx";
import type { ModelsPage, ModelsView } from "../server/models.ts";

const Models = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Models.preload?.();

const FAVOURITES = ["claudeAgent:claude-opus-5-5", "antigravity:gemini-4-neon", "claudeAgent:claude-sonnet-5-5"];

function view(): ModelsView {
  const value = { chain: [FAVOURITES[0]!], efforts: ["high"] };
  return {
    file: { path: "/models", present: false },
    active: "server",
    hostSelection: false,
    local: [],
    localReaders: [],
    localReview: null,
    efforts: ["low", "high"],
    bands: [{ from: 1, to: 10, source: "server", value }],
    routes: ["role.muse", "reviewer", "job.nightly"].map((route) => ({
      route,
      explicit: route === "job.nightly",
      editable: true,
      value: route === "job.nightly" ? { chain: ["claude-opus-5-5"], efforts: [null] } : value,
      inherited: value,
      label: "server (builder.complex)",
      local: null,
    })),
    review: { readers: { opus: { model: "missing" } }, tiers: [{ from: 1, to: 10, legs: ["opus"] }] },
  };
}
function show(models: string[] | null = FAVOURITES) {
  const page: ModelsPage = { view: view(), notes: [], favourites: models && { models, synced_at: "2026-11-26T08:00:00.000Z" } };
  vi.spyOn(Route, "useLoaderData").mockReturnValue(page as never);
  render(<Models />);
}
const tab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
const edit = (name: string) =>
  fireEvent.click(within(screen.getByRole("article", { name })).getByRole("button", { name: /Edit/ }));
const button = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = async () => {
  await act(async () => {
    button("Save changes");
  });
};
beforeEach(() => {
  saveModels.mockReset().mockResolvedValue({ ok: true, view: view() });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("model section drafts", () => {
  it("marks independent edits and saves or cancels only the selected tab", async () => {
    show();
    edit("builder row 1");
    change("Effort for model 1 for builder row 1", "low");
    tab(/Team roles/);
    expect(screen.getByText(/Inherited from server/)).toBeTruthy();
    edit("role.muse");
    button("Set explicitly");
    tab(/Ticket review/);
    edit("reviewer");
    change("Effort for model 1 for reviewer", "low");
    expect(saveModels).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText("Unsaved changes")).toHaveLength(3);
    button("Cancel");
    expect(screen.getAllByLabelText("Unsaved changes")).toHaveLength(2);
    tab(/Team roles/);
    await save();
    expect(saveModels).toHaveBeenCalledWith({
      data: { active: "server", section: "roles", changes: [{ route: "role.muse", value: view().bands[0]!.value }] },
    });
    expect(screen.getAllByLabelText("Unsaved changes")).toHaveLength(1);
    tab(/Builders/);
    edit("builder row 1");
    expect((screen.getByLabelText("Effort for model 1 for builder row 1") as HTMLSelectElement).value).toBe("low");
    button("Cancel");
    expect(saveModels).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Unsaved changes")).toBeNull();
  });

  it("groups providers, reorders efforts with models and keeps a failed draft for retry", async () => {
    show();
    tab(/Background jobs/);
    edit("job.nightly");
    expect(screen.getByRole("group", { name: "claudeAgent" })).toBeTruthy();
    button("Add a model to job.nightly");
    change("Effort for model 2 for job.nightly", "low");
    button("Move model 2 for job.nightly up");
    button("Add a model to job.nightly");
    button("Remove model 3 for job.nightly");
    saveModels.mockResolvedValueOnce({ ok: false, error: "Active selection changed" });
    await save();
    expect(screen.getByRole("alert").textContent).toContain("Active selection changed");
    expect((screen.getByLabelText("Effort for model 1 for job.nightly") as HTMLSelectElement).value).toBe("low");
    await save();
    expect(saveModels).toHaveBeenLastCalledWith({
      data: {
        active: "server",
        section: "jobs",
        changes: [{ route: "job.nightly", value: { chain: [FAVOURITES[1], "claude-opus-5-5"], efforts: ["low", null] } }],
      },
    });
  });

  it("retains ambiguous bare ids and missing reader models", () => {
    show([...FAVOURITES, "other:claude-opus-5-5"]);
    tab(/Background jobs/);
    edit("job.nightly");
    expect(screen.getByRole("option", { name: "claude-opus-5-5 (not a favourite)" })).toBeTruthy();
    tab(/Code reviews/);
    edit("opus");
    expect(screen.getByRole("option", { name: "missing (not a favourite)" })).toBeTruthy();
  });

  it("keeps saved models when no favourites have been synced and navigates tabs by keyboard", () => {
    show(null);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Builders" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "Background jobs", selected: true })).toBeTruthy();
    edit("job.nightly");
    expect(screen.getByText(/No T3 favourite/)).toBeTruthy();
    expect((screen.getByLabelText("Add a model to job.nightly") as HTMLButtonElement).disabled).toBe(true);
  });
});

it("refreshes clean rows without retargeting an unsaved draft on loader refresh", async () => {
  const page: ModelsPage = { view: view(), notes: [], favourites: null };
  const loader = vi.spyOn(Route, "useLoaderData").mockReturnValue(page as never);
  const { rerender } = render(<Models />);
  const updated = view();
  updated.active = "second";
  updated.bands[0]!.value.chain = ["new:model"];
  loader.mockReturnValue({ ...page, view: updated } as never);
  rerender(<Models />);
  expect(screen.getByText(/new:model/)).toBeTruthy();
  edit("builder row 1");
  change("Effort for model 1 for builder row 1", "low");
  loader.mockReturnValue(page as never);
  rerender(<Models />);
  saveModels.mockResolvedValueOnce({ ok: false, error: "Selection changed" });
  await save();
  expect(saveModels).toHaveBeenCalledWith({ data: expect.objectContaining({ active: "second" }) });
  button("Cancel");
  expect(screen.queryByText(/new:model/)).toBeNull();
});

it("suggests a valid split for the smaller range after a split", () => {
  show();
  edit("builder row 1");
  change("Split builder row 1 at", "9");
  button("Split builder row 1");
  expect((screen.getByLabelText("Split builder row 1 at") as HTMLInputElement).value).toBe("5");
});
