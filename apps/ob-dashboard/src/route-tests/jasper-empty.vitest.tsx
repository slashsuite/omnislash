// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Steering } from "../routes/projects/steering.tsx";

const { decide, invalidate } = vi.hoisted(() => ({ decide: vi.fn(), invalidate: vi.fn() }));
vi.mock("../server/jasper/steering.ts", () => ({ decideSteering: decide }));
vi.mock("@tanstack/react-router", async original => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useRouter: () => ({ invalidate }),
}));
afterEach(() => vi.resetAllMocks());
afterEach(cleanup);

it("keeps Test navigation and visible previews when another read fails", () => {
  const data = { today: "2026-12-31", workspace: "test" as const, total: 0, showing: "showing 0 of 0", rows: [],
    preview: { unavailable: true, links: [{ id: "example/R1", title: "Stock" }] } };
  const { rerender } = render(<Steering data={data} />);
  expect(screen.queryByText("showing 0 of 0")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("columnheader", { name: "Decision" })).toBeNull();
  screen.getByText("Some previews are unavailable.");
  expect(screen.getByRole("link", { name: /Stock/ }).getAttribute("href")).toBe("/projects/releases/example/R1");
  expect(screen.getByRole("link", { name: "Back to Projects" }).getAttribute("href")).toBe("/projects/test");
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<Steering data={{ ...data, preview: { unavailable: false, links: [] } }} />);
  screen.getByText("No releases are at Steering.");
  expect(screen.queryByText("Some previews are unavailable.")).toBeNull();
  rerender(<Steering data={{ ...data, preview: { unavailable: true, links: [] } }} />);
  screen.getByText("Some previews are unavailable.");
  expect(screen.queryByText("Near the Scoped gate")).toBeNull();
  rerender(<Steering data={null} />);
  screen.getByText("This page is not available to you.");
  expect(screen.queryByRole("link")).toBeNull();
  rerender(<Steering data={{ kind: "failed" }} />);
  screen.getByText("Steering could not be loaded. Reload the page. If it fails again, ask an administrator.");
  expect(screen.queryByRole("link")).toBeNull();
});

vi.mock("../server/jasper/gate.ts", () => ({}));
it("removes readiness and its link when the release pauses or visibility is lost", async () => {
  const { Route } = await import("../routes/projects/releases.$initiative.$release.gate.tsx");
  const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
  await Page.preload?.();
  const early = { kind: "early", id: "example/R1", workspace: "live", stage: 3, state: "active", stageName: "Scoping",
    checks: [{ label: "Questions", pass: true, recorded: true, empty: true },
      { label: "Scope", pass: true, recorded: true, empty: false }, { label: "Evidence", empty: false, pass: false, recorded: false },
      { label: "Cost", empty: false, pass: false, recorded: true }] } as const;
  const loader = vi.spyOn(Route, "useLoaderData").mockReturnValue({ ...early, checks: [...early.checks] });
  try {
    const { rerender } = render(<Page />);
    screen.getByRole("heading", { name: "2 of 4 checks pass" });
    expect(screen.getByText("None recorded").dataset.status).toBe("ok");
    screen.getByText("No questions or risks are recorded.");
    expect(screen.getByText("Pass").dataset.status).toBe("ok");
    expect(screen.getByText("Not recorded").dataset.status).toBe("todo");
    expect(screen.getByText("Pending").dataset.status).toBe("wait");
    expect(screen.getByRole("link").getAttribute("href")).toBe("/projects/releases/example/R1/scoping");
    expect(screen.queryByRole("button")).toBeNull();
    loader.mockReturnValue({ ...early, stage: 1, stageName: "Intake", state: "paused", checks: null });
    rerender(<Page />);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/projects/releases/example/R1");
    expect(screen.queryByText("Evidence")).toBeNull();
    loader.mockReturnValue(null);
    rerender(<Page />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/It is at stage/)).toBeNull();
  } finally {
    loader.mockRestore();
  }
});

const row = {
  id: "example/R1", initiative_key: "example", seq: 1, title: "Stock", business: "Stores", stage: 5,
  state: "active" as const, workspace: "live" as const, opened_at: "2026-01-01", stage_entered_at: "2026-02-01",
  closed_at: null, close_reason: null, needs: 1, popia: "Cleared", cost: null, valueAMonth: null,
  expectedN: 3, subState: "steering" as const, nextReviewOn: null, deadline: null,
  can: { start: true, wait: true, ceo: true },
};
const agenda = { today: "2026-12-31", rows: [row], workspace: row.workspace, total: 1, showing: "showing 1 of 1", preview: null };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

it("hides each denied decision and its input, explaining when none are available", () => {
  const view = (start: boolean, wait: boolean, ceo: boolean) =>
    <Steering data={{ ...agenda, rows: [{ ...row, can: { start, wait, ceo } }] }} />;
  const { rerender } = render(view(false, true, false));
  expect(screen.getAllByRole("button")).toEqual([button("Wait")]);
  screen.getByLabelText("Next review");
  expect(screen.queryByLabelText("Deadline")).toBeNull();
  expect(screen.queryByText(/Only the steering recorder/)).toBeNull();
  rerender(view(false, false, true));
  expect(screen.getAllByRole("button")).toEqual([button("CEO")]);
  expect(screen.queryByLabelText("Next review")).toBeNull();
  rerender(view(false, false, false));
  screen.getByText("Only the steering recorder can record this decision.");
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByLabelText("Deadline")).toBeNull();
});

it("explains date limits independently and rolls server dates into the next month and year", () => {
  const { rerender } = render(<Steering data={agenda} />);
  const review = screen.getByLabelText<HTMLInputElement>("Next review");
  const deadline = screen.getByLabelText<HTMLInputElement>("Deadline");
  const reason = (name: string, message: string) => {
    expect(button(name).disabled).toBe(true);
    expect(button(name).getAttribute("aria-describedby")).toBe(screen.getByText(message).id);
  };
  expect(review.min).toBe("2027-01-01");
  expect(deadline.min).toBe(review.min);
  reason("Wait", "Choose a review date first.");
  reason("CEO", "Choose a deadline first.");
  const validity = vi.spyOn(review.validity, "badInput", "get").mockReturnValue(true);
  fireEvent.input(review);
  reason("Wait", "Choose a date after today.");
  validity.mockRestore();
  fireEvent.input(review);
  for (const value of ["2026-12-30", "2026-12-31"]) {
    fireEvent.change(review, { target: { value } });
    reason("Wait", "Choose a date after today.");
  }
  fireEvent.change(review, { target: { value: review.min } });
  expect(button("Wait").disabled).toBe(false);
  expect(button("Wait").hasAttribute("aria-describedby")).toBe(false);
  fireEvent.change(deadline, { target: { value: agenda.today } });
  reason("CEO", "Choose a date after today.");
  expect(button("Wait").disabled).toBe(false);
  rerender(<Steering data={{ ...agenda, today: "2028-02-29" }} />);
  expect(review.min).toBe("2028-03-01");
  expect(button("Wait").disabled).toBe(true);
});

it.each(["Start", "Wait", "CEO"])("saves %s with its revision and relevant date, then refreshes", async name => {
  const pending = Promise.withResolvers<{ ok: true }>();
  decide.mockReturnValueOnce(pending.promise);
  render(<Steering data={agenda} />);
  fireEvent.change(screen.getByLabelText("Next review"), { target: { value: "2027-01-01" } });
  fireEvent.change(screen.getByLabelText("Deadline"), { target: { value: "2027-01-02" } });
  fireEvent.click(button(name));
  screen.getByText("Saving…");
  expect(screen.getByRole<HTMLFieldSetElement>("group").disabled).toBe(true);
  expect(decide).toHaveBeenCalledWith({ data: { releaseId: row.id, expectedN: 3, move: name.toLowerCase(),
    ...(name === "Wait" && { nextReviewOn: "2027-01-01" }), ...(name === "CEO" && { nextDeadline: "2027-01-02" }) } });
  expect(invalidate).not.toHaveBeenCalled();
  await act(async () => pending.resolve({ ok: true }));
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Saving…")).toBeNull();
});

it("warns about an unknown save outcome without showing submitted text", async () => {
  decide.mockRejectedValueOnce(new Error("private input"));
  render(<Steering data={agenda} />);
  fireEvent.click(button("Start"));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not confirm the decision. Reload to check the release.");
  expect(screen.queryByText(/private input/)).toBeNull();
  expect(invalidate).not.toHaveBeenCalled();
});

it.each(["steering_started", "steering_wait", "steering_dispute"] as const)("explains %s without offering another move", subState => {
  const recorded = { ...row, subState, nextReviewOn: "2027-01-01", deadline: "2027-01-02" };
  const { rerender } = render(<Steering data={{ ...agenda, rows: [recorded] }} />);
  const message = subState === "steering_started" ? "Decision recorded." : "Decision recorded. No page can record the next decision yet.";
  screen.getByText(message);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<Steering data={{ ...agenda, rows: [{ ...recorded, can: { start: false, wait: false, ceo: false } }] }} />);
  screen.getByText(message);
});
