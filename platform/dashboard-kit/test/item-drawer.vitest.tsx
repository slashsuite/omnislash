// Component tests (happy-dom). Named *.vitest.tsx so `bun test` never matches them; `vitest run` includes them (vitest.config.ts).
// @vitest-environment happy-dom
// OB-1939: the item drawer shows nothing of the previous item while the next loads, offers only the
// buttons the server accepts, and ignores a transition result that arrives after a switch.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// OB-2204: the drawer takes its three server functions as props, so these are plain stubs, not a module mock.
import { activity, ticketSummary } from "../src/lib/ticket-summary.ts";
import { ItemDrawer } from "../src/components/ItemDrawer.tsx";
import type { ItemDetail } from "../src/lib/types.ts";

const getItem = vi.fn();
const transitionItem = vi.fn();
const setTodayRank = vi.fn();
const fns = { getItem, transitionItem, setTodayRank };

function detail(over: Partial<ItemDetail>): ItemDetail {
  return {
    id: "1",
    type: "task",
    title: "an item",
    status: "open",
    priority: null,
    effective_priority: "p2",
    today_rank: null,
    project: null,
    kind: null,
    block_reason: null,
    block_owner: null,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    closed_at: null,
    body: null,
    tags: [],
    links: [],
    linear: null,
    detail: null,
    events: [],
    prs: [],
    valid_next: [],
    ...over,
  };
}

const byId: Record<string, ItemDetail> = {};
beforeEach(() => {
  for (const k of Object.keys(byId)) delete byId[k];
  getItem.mockReset();
  transitionItem.mockReset();
  setTodayRank.mockReset();
  getItem.mockImplementation(async ({ data }: { data: { id: string } }) => byId[data.id]);
});
afterEach(cleanup);

// The drawer's own icon close button has no text; the action buttons are the ones with a visible label.
const names = () => screen.queryAllByRole("button").map((b) => b.textContent ?? "").filter((t) => t !== "");
const btn = (n: string) => screen.getAllByRole("button").find((b) => b.textContent === n)!;
const has = (n: string) => screen.queryAllByRole("button").some((b) => b.textContent === n);

async function open(id: string) {
  const view = render(<ItemDrawer itemId={id} onClose={() => {}} {...fns} />);
  await screen.findByText(byId[id]!.title);
  return view;
}

describe("switching items", () => {
  it("shows no A title or buttons while B loads, then B's", async () => {
    byId.A = detail({ id: "A", title: "Item A", status: "open", valid_next: ["in_progress"] });
    byId.B = detail({ id: "B", title: "Item B", status: "ready", valid_next: ["done"] });
    const view = await open("A");
    expect(has("Start")).toBe(true);

    let resolveB!: (d: ItemDetail) => void;
    getItem.mockImplementationOnce(() => new Promise<ItemDetail>((r) => (resolveB = r)));
    view.rerender(<ItemDrawer itemId="B" onClose={() => {}} {...fns} />);

    expect(screen.queryByText("Item A")).toBeNull();
    expect(has("Start")).toBe(false);
    expect(screen.getByText("Loading…")).toBeTruthy();

    await act(async () => resolveB(byId.B!));
    expect(await screen.findByText("Item B")).toBeTruthy();
    expect(has("Close")).toBe(true);
    expect(has("Start")).toBe(false);
  });

  it("a transition on A that resolves after the switch does not replace B", async () => {
    byId.A = detail({ id: "A", title: "Item A", status: "open", valid_next: ["in_progress"] });
    byId.B = detail({ id: "B", title: "Item B", status: "ready", valid_next: ["done"] });
    let resolveA!: (d: ItemDetail) => void;
    transitionItem.mockImplementation(() => new Promise<ItemDetail>((r) => (resolveA = r)));
    const view = await open("A");
    await act(async () => void fireEvent.click(btn("Start")));

    view.rerender(<ItemDrawer itemId="B" onClose={() => {}} {...fns} />);
    expect(await screen.findByText("Item B")).toBeTruthy();

    await act(async () => resolveA(detail({ id: "A", title: "Item A", status: "in_progress", valid_next: ["ready"] })));
    expect(screen.getByText("Item B")).toBeTruthy();
    expect(screen.queryByText("Item A")).toBeNull();
    expect(has("Close")).toBe(true);
    expect(has("Ready")).toBe(false);
  });
});

describe("button sets", () => {
  it("a done item shows Reopen, sent as reopen", async () => {
    byId.D = detail({ id: "D", title: "Done one", status: "done", valid_next: ["open"] });
    transitionItem.mockResolvedValue(byId.D);
    await open("D");
    expect(names()).toEqual(["Reopen", "Add to Today"]);
    await act(async () => void fireEvent.click(btn("Reopen")));
    expect(transitionItem).toHaveBeenCalledWith({ data: { id: "D", action: "reopen" } });
  });

  it("an in_progress item shows no Reopen, and Back to open moves to open", async () => {
    byId.X = detail({ id: "X", title: "Mid", status: "in_progress", valid_next: ["open", "done"] });
    transitionItem.mockResolvedValue(byId.X);
    await open("X");
    expect(has("Reopen")).toBe(false);
    await act(async () => void fireEvent.click(btn("Back to open")));
    expect(transitionItem).toHaveBeenCalledWith({ data: { id: "X", action: "move", to: "open" } });
  });

  it("a blocked item shows Unblock first and no Reopen", async () => {
    byId.K = detail({
      id: "K",
      title: "Stuck",
      status: "blocked",
      block_reason: "waiting",
      valid_next: ["open", "in_progress", "ready", "done"],
    });
    transitionItem.mockResolvedValue(byId.K);
    await open("K");
    expect(names()).toEqual(["Unblock", "Back to open", "Start", "Ready", "Close", "Add to Today"]);
    await act(async () => void fireEvent.click(btn("Unblock")));
    expect(transitionItem).toHaveBeenCalledWith({ data: { id: "K", action: "unblock" } });
    await act(async () => void fireEvent.click(btn("Start")));
    expect(transitionItem).toHaveBeenCalledWith({ data: { id: "K", action: "start" } });
  });

  it("a linear_ref at qa_ready shows QA and sends a move to qa", async () => {
    byId.L = detail({ id: "L", type: "linear_ref", title: "Linear", status: "qa_ready", valid_next: ["qa", "blocked", "done"] });
    transitionItem.mockResolvedValue(byId.L);
    await open("L");
    expect(has("QA")).toBe(true);
    expect(has("Block…")).toBe(true);
    await act(async () => void fireEvent.click(btn("QA")));
    expect(transitionItem).toHaveBeenCalledWith({ data: { id: "L", action: "move", to: "qa" } });
  });

  it("merged, qa_ready and an unknown status get a button too", async () => {
    byId.M = detail({ id: "M", title: "Ready one", status: "ready", valid_next: ["merged", "qa_ready", "weird"] });
    transitionItem.mockResolvedValue(byId.M);
    await open("M");
    expect(names().slice(0, 3)).toEqual(["Merged", "QA ready", "weird"]);
    await act(async () => void fireEvent.click(btn("weird")));
    expect(transitionItem).toHaveBeenCalledWith({ data: { id: "M", action: "move", to: "weird" } });
  });
});

describe("start, close and rank go through the passed functions", () => {
  it("Start sends start, Close sends close, Add to Today sends the rank", async () => {
    byId.S = detail({ id: "S", title: "Do it", status: "open", valid_next: ["in_progress", "done"] });
    transitionItem.mockImplementation(async ({ data }: { data: { action: string } }) =>
      detail({ id: "S", title: "Do it", status: data.action === "start" ? "in_progress" : "done", valid_next: ["done"] }),
    );
    setTodayRank.mockResolvedValue(detail({ id: "S", title: "Do it", status: "done", today_rank: 3 }));
    await open("S");

    await act(async () => void fireEvent.click(btn("Start")));
    expect(transitionItem).toHaveBeenLastCalledWith({ data: { id: "S", action: "start" } });
    expect(await screen.findByText("In progress")).toBeTruthy();

    await act(async () => void fireEvent.click(btn("Close")));
    expect(transitionItem).toHaveBeenLastCalledWith({ data: { id: "S", action: "close" } });

    fireEvent.change(screen.getByLabelText("today rank"), { target: { value: "3" } });
    await act(async () => void fireEvent.click(btn("Add to Today")));
    expect(setTodayRank).toHaveBeenCalledWith({ data: { id: "S", rank: 3 } });
    expect(await screen.findByText("rank 3")).toBeTruthy();
  });
});

describe("ticket pull requests", () => {
  it("links short numbers beside their repositories in evidence", async () => {
    const url = "https://github.com/acme/web/pull/43";
    byId.A = detail({ body: "Release notes", detail: { pr_url: url }, prs: [
      { pr: "acme/web#43", url, latest_type: "land", ts: null },
      { pr: "acme/api#43", url: null, latest_type: "review", ts: null },
    ] });
    await open("A");
    fireEvent.click(screen.getByText("Evidence · Pull requests"));
    const link = screen.getByRole("link", { name: "#43" });
    expect(link.getAttribute("href")).toBe(url);
    expect(link.closest("li")?.textContent).toContain("acme/web");
    expect(screen.getByText("acme/api").closest("li")?.textContent).toContain("#43");
    expect(screen.queryByText(url)).toBeNull();
    expect(link.compareDocumentPosition(screen.getByText("Release notes")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("omits empty evidence", async () => {
    byId.A = detail({});
    await open("A");
    expect(screen.queryByText(/Pull requests/i)).toBeNull();
  });
});

describe("ticket overview", () => {
  const current = { phase: "building", agent: "Ali", reason: null, verdict: null, blockers: [], decision: null };
  const context = { current, parents: [], epic: null };
  it("keeps the technical section intact and never takes a preview from a note or example", async () => {
    const technical = ["## Drilled", "Private instructions", "### Example", "~~~", "## Done when", "~~~",
      "> ## Summary", "#### Nested", "- Last example", ""].join("\r\n");
    const body = technical + "## Done when\r\n- [x] Tested\r\n- [ ] Pending\r\n[2026-01-01T00:00:00.000Z] Merge now";
    const brief = ticketSummary(body);
    expect(brief.drilled).toEqual([technical]);
    expect(brief.purpose).toBe("");
    expect(brief.update).toContain("Merge now");
    byId.A = detail({ body });
    await open("A");
    expect(screen.getByText("Decision status unavailable")).toBeTruthy();
    expect(screen.getByText("Drilled (technical details)").closest("details")?.open).toBe(false);
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map(b => [b.checked, b.disabled])).toEqual([[true, true], [false, true]]);
    expect(byId.A.body).toBe(body);
    expect(ticketSummary("## Drilled\n\n## Done when\nYes").drilled).toEqual([]);
    expect(ticketSummary("Legacy\n[2026-02-01T00:00:00.000Z] New\n## Summary\nOld action").purpose).toBe("Legacy");
  });

  it("keeps the lifecycle separate from work in flight and gives closure precedence after a write", async () => {
    byId.A = detail({ context, valid_next: ["done"] });
    transitionItem.mockResolvedValue(detail({ context, status: "done", tags: ["needs-owner"] }));
    await open("A");
    expect(screen.getByText("Open")).toBeTruthy();
    expect(screen.getByText("Assigned to Ali")).toBeTruthy();
    expect(screen.getByText("● Building")).toBeTruthy();
    const strip = screen.getByRole("list", { name: "Ticket progress" });
    expect(strip.querySelector("[aria-current]")?.textContent).toBe("Building");
    expect(strip.textContent).not.toContain("✓");
    await act(async () => void fireEvent.click(btn("Close")));
    expect(screen.getByText("No open decision")).toBeTruthy();
    expect(screen.queryByText("● Building")).toBeNull();
    expect(strip.querySelector("[aria-current]")?.textContent).toBe("Done");
    expect(strip.textContent).not.toContain("✓");
  });

  it("marks only recorded advances from the active run during review", async () => {
    const move = { kind: "transition" as const, ts: "2026-11-01T00:00:00Z", who: "Jo",
      from: "building", to: "handed-off", note: null, event: null, spinoff_row: 4 };
    byId.A = detail({ context: { ...context, current: { ...current, phase: "gating", runId: 4 } },
      decisions: [move, { ...move, spinoff_row: 3, from: "queued", to: "building" }] });
    await open("A");
    const strip = screen.getByRole("list", { name: "Ticket progress" });
    expect(strip.querySelector("[aria-current]")?.textContent).toBe("Review");
    expect(strip.textContent).toContain("Building ✓");
    expect(strip.textContent).not.toContain("Ready ✓");
  });

  it("shows the blocker alongside a pending owner decision", async () => {
    byId.A = detail({ context: { ...context, current: { ...current, blockers: ["Awaiting permit"], decision: "owner" } } });
    await open("A");
    expect(screen.getByText("Blocked by Awaiting permit")).toBeTruthy();
    expect(screen.getByText("Owner decision needed")).toBeTruthy();
  });

  it("interleaves tied transitions with unrelated activity exactly once", () => {
    const ts = "2026-11-01T00:00:00Z";
    const event = { ts, type: "transition", source: "ob", actor: "Jo", cause: null };
    const d = { kind: "transition" as const, ts, who: "Jo", from: "open", to: "ready", note: "Checked", event: null, spinoff_row: null };
    const rows = activity(detail({ events: [{ ...event, id: 3 }, { ...event, id: 2, source: "git" }, { ...event, id: 1 }],
      decisions: [{ ...d, from: "ready", to: "done" }, d] }));
    expect(rows.map(r => r.text)).toEqual(["Ready → Done", "Transition", "Open → Ready"]);
    expect(rows[0]).toMatchObject({ actor: "Jo", reason: "Checked", ts });
  });
});

it.each([
  [7, "complex", "Dispatch complexity 7/10 (complex)"],
  [null, "complex", "Complexity · complex (score not recorded)"],
  [4, null, "Dispatch complexity 4/10 (tier not recorded)"],
  [null, null, "Complexity not recorded"],
] as const)("shows only recorded complexity fields for %s and %s", async (complexity, tier, expected) => {
  byId.A = detail({ effective_priority: "urgent", context: { parents: [], epic: null, current: {
    complexity, tier, phase: null, verdict: null, reason: null, blockers: [], decision: null, agent: null,
  } } });
  await open("A");
  expect(screen.getByText(expected)).toBeTruthy();
  expect(screen.queryByText(/raised from|original estimate/i)).toBeNull();
});

it("keeps dated notes separate when the original ends in technical details", () => {
  const original = "## Drilled\r\nExample\r\n~~~\r\n[2026-12-22T12:00:00.000Z] Sample\r\n~~~\r\n";
  const note = "[2026-12-23T12:00:00.000Z] Update\n## Drilled\nOld description";
  const brief = ticketSummary(original + note);
  expect(brief.drilled).toEqual([original]);
  expect(brief.purpose).toBe("");
  expect(brief.notesBody).toBe(note);
  expect(brief.update).toBe(note.split("\n")[0]);
  const quoted = "## Drilled\n> Context\n> [2026-12-20T12:00:00.000Z] Example\n";
  expect(ticketSummary(quoted + note)).toMatchObject({ drilled: [quoted], notesBody: note });
});

it("uses the canonical ref without a numeric prefix in a drawer with no link helper", async () => {
  byId.A = detail({ ref: "APP-12", links: [
    { direction: "in", rel_type: "blocks", other: "APP-13" },
    { direction: "out", rel_type: "references", other: "42" },
  ] });
  await open("A");
  expect(screen.getByLabelText("Ticket").textContent).toContain("› APP-12");
  expect(screen.getByText("APP-13")).toBeTruthy();
  expect(screen.getByText("#42")).toBeTruthy();
});

it("keeps dated table rows inside the technical section and following criteria visible", () => {
  const table = "## Drilled\nTime | Event\n--- | ---\n[2026-01-01T00:00:00.000Z] | Example\n\n";
  const criteria = "## Done when\n- [ ] Works";
  const brief = ticketSummary(table + criteria);
  expect(brief.drilled).toEqual([table]);
  expect(brief.update).toBeUndefined();
  expect(brief.success).toEqual([criteria]);
  const note = "[2026-01-02T00:00:00.000Z] New information";
  expect(ticketSummary(table.trimEnd() + "\n" + note).update).toBe(note);
  const emptyCell = table.replace("| Example", "|  ");
  expect(ticketSummary(emptyCell + criteria)).toMatchObject({ drilled: [emptyCell], success: [criteria] });
  const escaped = note + " a \\| b";
  expect(ticketSummary(table.trimEnd() + "\n" + escaped + "\n## Next step\nMerge now"))
    .toMatchObject({ update: escaped, next: "" });
  const trailingEscape = note + " \\|";
  expect(ticketSummary(table.trimEnd() + "\n" + trailingEscape).update).toBe(trailingEscape);
});

it("recognizes formatted section headings without leaking the technical paragraph", () => {
  const technical = "## **Drilled**\nPrivate\n";
  const criteria = "## *Done* [when](https://example.test)\nOK";
  expect(ticketSummary(technical + criteria)).toMatchObject({
    purpose: "", drilled: [technical], success: [criteria],
  });
});

it("preserves indented code after extracting the purpose", async () => {
  const example = "    ## Fake heading\r\n    example";
  const body = "## Summary\r\nPurpose\r\n\r\n" + example;
  byId.A = detail({ body });
  await open("A");
  expect(screen.queryByRole("heading", { name: "Fake heading" })).toBeNull();
  expect(screen.getByText(/## Fake heading/).closest("pre")?.textContent).toContain("example");
  expect(ticketSummary(example).remaining).toBe(example);
});

it("never removes a code prefix that matches a later purpose", () => {
  const body = "## Summary\n\n    run --dry-run\n\nrun";
  expect(ticketSummary(body)).toMatchObject({ purpose: "run", remaining: body });
  expect(ticketSummary("## Drilled\nPrivate\n## **Summary**\nrun\n\n    run --dry-run").remaining)
    .toBe("    run --dry-run");
});
