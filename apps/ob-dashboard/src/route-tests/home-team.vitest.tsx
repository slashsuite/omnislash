// Route component tests (happy-dom). Named *.vitest.tsx so repo-root `bun test` skips them; `vitest run` includes them.
// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StatusSnapshot } from "../../../../platform/dashboard-kit/src/lib/types.ts";

const rt = vi.hoisted(() => ({ snap: null as { status: Pick<StatusSnapshot, "needs_review" | "focus"> } | null }));
vi.mock("../server/items.ts", () => ({
  getHome: vi.fn(async () => ({ needs_review: [], focus: [] })),
  getItem: vi.fn(),
  setTodayRank: vi.fn(),
  transitionItem: vi.fn(),
}));
vi.mock("../../../../platform/dashboard-kit/src/lib/useRealtime.ts", () => ({
  useRealtime: () => ({ snap: rt.snap, connected: rt.snap !== null }),
}));
vi.mock("@tanstack/react-router", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, useRouter: () => ({ invalidate: vi.fn() }) };
});

import { Route } from "../routes/index.tsx";
import { DashboardTeam } from "../components/ObFrame.tsx";

const Home = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Home.preload?.();

const DATA: Pick<StatusSnapshot, "needs_review" | "focus"> = {
  needs_review: [
    { id: "a-slash", ticket: "APP-1", branch: "app-1", status: "needs-human", note: "slash question", team: "slash" },
    { id: "a-other", ticket: "APP-2", branch: "app-2", status: "needs-human", note: "other question", team: "_other" },
  ],
  focus: [
    { id: "f-slash", title: "Slash focus item", status: "open", priority: "high", block_reason: null, block_owner: null, today_rank: 1, team: "slash" },
    { id: "f-personal", title: "Personal focus item", status: "open", priority: "high", block_reason: null, block_owner: null, today_rank: 2, team: "personal" },
  ],
};

function show(team?: string) {
  vi.spyOn(Route, "useLoaderData").mockReturnValue(DATA as never);
  return render(<DashboardTeam.Provider value={team ?? ""}><Home /></DashboardTeam.Provider>);
}

afterEach(() => {
  rt.snap = null;
  cleanup();
  vi.restoreAllMocks();
});

describe("Home route team filtering", () => {
  it("shows every needs_review and focus row under All teams", () => {
    show();
    const review = within(screen.getByRole("article", { name: "To review" }));
    expect(review.getByText("slash question")).toBeTruthy();
    expect(review.getByText("other question")).toBeTruthy();
    const focus = within(screen.getByRole("article", { name: "Focus" }));
    expect(focus.getByText("Slash focus item")).toBeTruthy();
    expect(focus.getByText("Personal focus item")).toBeTruthy();
  });

  it("filters SSR loader data by ?team=", () => {
    show("slash");
    const review = within(screen.getByRole("article", { name: "To review" }));
    expect(review.getByText("slash question")).toBeTruthy();
    expect(review.queryByText("other question")).toBeNull();
    const focus = within(screen.getByRole("article", { name: "Focus" }));
    expect(focus.getByText("Slash focus item")).toBeTruthy();
    expect(focus.queryByText("Personal focus item")).toBeNull();
  });

  it("filters live realtime snapshot pushes by ?team=", () => {
    rt.snap = {
      status: {
        needs_review: [
          { id: "live-other", ticket: "APP-9", branch: "app-9", status: "needs-human", note: "live other question", team: "_other" },
          { id: "live-slash", ticket: "APP-8", branch: "app-8", status: "needs-human", note: "live slash question", team: "slash" },
        ],
        focus: [
          { id: "live-f-other", title: "Live other focus", status: "open", priority: "high", block_reason: null, block_owner: null, today_rank: 1, team: "_other" },
          { id: "live-f-slash", title: "Live slash focus", status: "open", priority: "high", block_reason: null, block_owner: null, today_rank: 2, team: "slash" },
        ],
      },
    };
    show("_other");
    const review = within(screen.getByRole("article", { name: "To review" }));
    expect(review.getByText("live other question")).toBeTruthy();
    expect(review.queryByText("live slash question")).toBeNull();
    const focus = within(screen.getByRole("article", { name: "Focus" }));
    expect(focus.getByText("Live other focus")).toBeTruthy();
    expect(focus.queryByText("Live slash focus")).toBeNull();
  });
});
