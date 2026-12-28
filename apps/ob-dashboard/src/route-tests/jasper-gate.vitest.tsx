// @vitest-environment happy-dom
import { NOT_RECORDED } from "../../../cli/src/release-facts.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "../routes/projects/releases.$initiative.$release.gate.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<typeof import("@tanstack/react-router")>(),
  useRouter: () => ({ invalidate }),
}));
const { invalidate, sign, refuse } = vi.hoisted(() => ({ invalidate: vi.fn(), sign: vi.fn(), refuse: vi.fn() }));
vi.mock("../server/jasper/gate.ts", () => ({ signScopedGate: sign, refuseScopedGate: refuse }));

const empty = { state: "none", role: false, canSign: false };
const missing = { key: "missing", error: "Signing is off until the signing key is set.", plan_signed: empty, sign_pack_v2: empty };
function show(over: object, stage = 4) {
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "gate", atGate: stage === 4, release: { id: "Example/R1", stage }, groups: [], popia: [], checks: [],
    snapshot: { id: "Example/R1/S-1", n: 1, frozen_at: "2026-12-21", frozen_by: "Manager" },
    signing: { ...missing, key: "ready", error: null, ...over },
  } as never);
  render(<Page />);
}

const Page = Route.options.component as (() => React.ReactElement) & { preload?: () => Promise<void> };
await Page.preload?.();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it.each([
  [null, "This page is not available to you."],
  [{ kind: "failed" } as const, "The gate could not be loaded. Reload the page. If it fails again, ask an administrator."],
])("explains why the gate is unavailable for %j", (view, message) => {
  vi.spyOn(Route, "useLoaderData").mockReturnValue(view);
  render(<Page />);
  screen.getByText(message);
  expect(screen.queryByRole("button")).toBeNull();
});

it("offers Overview when the gate loads without a snapshot", () => {
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "gate", atGate: true, release: { id: "Example/R1", stage: 4 }, snapshot: null, signing: null,
  } as never);
  render(<Page />);
  screen.getByRole("heading", { name: "No frozen snapshot yet." });
  expect(screen.getByRole("link", { name: "Open Overview" }).getAttribute("href")).toBe("/projects/releases/Example/R1");
});

it("distinguishes passing gate checks, gaps and missing records", () => {
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    signing: missing, atGate: true, release: { id: "Example/R1" }, groups: [], popia: [],
    snapshot: { n: 1, frozen_at: "2026-12-21", frozen_by: "Manager" },
    checks: [{ id: "check-1", label: "Questions", state: "pass", gaps: [], note: "Sources are not recorded yet." },
      ...["pass", "gaps", "not_recorded"].map(state => ({ id: state, label: state, state, gaps: [] }))],
  } as never);
  render(<Page />);
  screen.getByRole("heading", { name: "Signatures" });
  expect(screen.getAllByText("Not signed")).toHaveLength(2);
  screen.getByText("Signing is off until the signing key is set.");
  expect(screen.queryByRole("button", { name: /^Sign / })).toBeNull();
  expect(screen.getByText("None recorded").dataset.status).toBe("ok");
  screen.getByText("No questions or risks are recorded.");
  screen.getByText("Sources are not recorded yet.");
  expect(screen.getByText("Pass").dataset.status).toBe("ok");
  expect(screen.getByText("Gaps").dataset.status).toBe("hot");
  expect(screen.getByText("Not recorded").dataset.status).toBe("todo");
});

it.each([3, 4])("displays %i recorded gaps on the gate", count => {
  const gaps = [...Array.from({ length: count }, (_, i) => "Missing " + i), NOT_RECORDED];
  const check = { id: "check-1", label: "Questions", pass: false, gaps };
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    kind: "gate", signing: missing, atGate: true, release: { id: "Example/R1" }, groups: [], popia: [],
    snapshot: { n: 1, frozen_at: "2026-12-21", frozen_by: "Manager" },
    checks: [{ ...check, state: "gaps" }],
  } as never);
  render(<Page />);
  expect(screen.queryByText(NOT_RECORDED)).toBeNull();
  expect(screen.queryByText("4 gaps") !== null).toBe(count === 4);
  for (const gap of gaps.slice(0, count)) {
    expect(screen.getByText(gap).closest("details")?.open).toBe(count > 3 ? false : undefined);
  }
});

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
it.each([["plan_signed", "Sign package"], ["sign_pack_v2", "Sign pack v2"]])("confirms only the authorised %s decision", async (decision, label) => {
  show({ [decision]: { ...empty, role: true, canSign: true }, canRefuse: true });
  expect(screen.getAllByRole("button", { name: /^Sign / })).toHaveLength(1);
  fireEvent.click(button(label));
  screen.getByText("Sign snapshot S-1? You cannot undo a signature.");
  fireEvent.click(button("Cancel"));
  expect(sign).not.toHaveBeenCalled();
  fireEvent.click(button(label));
  const pending = Promise.withResolvers<{ error: string }>();
  sign.mockReturnValueOnce(pending.promise);
  fireEvent.click(button("Sign"));
  expect(button("Signing…").disabled).toBe(true);
  pending.resolve({ error: "This package changed. Reload the gate before you sign." });
  expect((await screen.findByRole("alert")).textContent).toContain("This package changed.");
  button("Reload gate");
});

it("keeps the refusal draft after a failed save", async () => {
  show({ ...missing, key: "failed", error: "Signing is not available because the signing key could not be read. Ask an administrator to check it.", canRefuse: true });
  screen.getByText(/Signing is not available/);
  const submit = button("Refuse and return to Scoping");
  expect(submit.disabled).toBe(true);
  const reason = screen.getByLabelText("Reason for refusal") as HTMLTextAreaElement;
  fireEvent.change(reason, { target: { value: "Review dates" } });
  refuse.mockResolvedValueOnce({ error: "Try again" });
  fireEvent.click(submit);
  await screen.findByRole("alert");
  expect(reason.value).toBe("Review dates");
  refuse.mockResolvedValueOnce({ ok: true });
  fireEvent.click(submit);
  await waitFor(() => expect(invalidate).toHaveBeenCalled());
  screen.getByText("Returned to Scoping.");
});

it("warns a viewer about unverifiable approval and hides decisions", () => {
  show({ plan_signed: { state: "unverified" } }, 5);
  screen.getByText("Cannot verify");
  screen.getByText(/This release passed the gate/);
  expect(screen.queryByText("Scope approved")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("shows both verified decisions without controls after approval", () => {
  const signed = { state: "signed", name: "Owner", date: "2026-12-20T10:00:00Z" };
  show({ plan_signed: signed, sign_pack_v2: signed, solo: true }, 5);
  screen.getByRole("heading", { name: "Scope approved" });
  screen.getByText("Solo sign-off");
  expect(screen.getAllByText(/Signed by Owner on/)).toHaveLength(2);
  expect(screen.queryByRole("button")).toBeNull();
});

it("explains an unavailable second decision and keeps refusal available", () => {
  show({ plan_signed: { state: "unverified" }, canRefuse: true,
    sign_pack_v2: { ...empty, role: true, disabledReason: "Return the package to Scoping." } });
  expect(button("Sign pack v2").disabled).toBe(true);
  screen.getByText("Return the package to Scoping.");
  screen.getByLabelText("Reason for refusal");
});

it("requires a reload after losing the signature response", async () => {
  show({ plan_signed: { ...empty, role: true, canSign: true } });
  sign.mockRejectedValueOnce(new Error("transport detail"));
  fireEvent.click(button("Sign package"));
  fireEvent.click(button("Sign"));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not confirm the signature. Reload the gate before trying again.");
  expect(button("Sign package").disabled).toBe(true);
});
