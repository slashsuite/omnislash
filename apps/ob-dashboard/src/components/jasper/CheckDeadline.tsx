import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { Deadlines } from "../../../../cli/src/check-deadlines.ts";
import { updateDeadline } from "../../server/jasper/check-deadlines.ts";
import { StatusPill } from "./StatusPill.tsx";

export type DeadlineView = { deadlines?: Deadlines | null | undefined };
type Check = { id: string; label: string };

export function CheckDeadline({ deadlines, check }: DeadlineView & { check: Check }) {
  const row = deadlines?.rows[check.id];
  if (!deadlines || !row) return <p className="text-sm">Deadline unavailable</p>;
  return <div className="my-2 flex flex-wrap items-center gap-2">
    <span className="text-sm">{row.due_on ? "Due " + row.due_on : "No due date"}</span>
    {row.overdue && <StatusPill tone="hot">Overdue</StatusPill>}
    {deadlines.editable && <Editor key={[deadlines.initiative, deadlines.release, row.revision].join("/")}
      target={deadlines} check={check} row={row} />}
  </div>;
}

function Editor({ target, check, row }: { target: Deadlines; check: Check; row: Deadlines["rows"][string] }) {
  const router = useRouter();
  const [date, setDate] = useState(row.due_on ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(due_on: string | null) {
    setPending(true);
    setError(null);
    try {
      const { initiative, release, workspace, area } = target;
      const result = await updateDeadline({ data: {
        initiative, release, workspace, area, check_id: check.id, expected: row.revision, due_on,
      } });
      if (result.error) setError(result.error);
      else await router.invalidate();
    } catch {
      setError("Could not confirm the save. Reload before trying again.");
    } finally {
      setPending(false);
    }
  }
  const button = "rounded border border-slate-600 px-3 py-2 disabled:opacity-50";
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-base">
    <input aria-label={"Due date for " + check.label} type="date" value={date} disabled={pending}
      className="min-w-0 max-w-full rounded border border-slate-600 bg-slate-900 p-2 text-white [color-scheme:dark]"
      onChange={event => setDate(event.target.value)} />
    <button className={button} type="button" disabled={pending || !date || date === row.due_on} onClick={() => void save(date)}>Save</button>
    <button className={button} type="button" disabled={pending || !row.due_on} onClick={() => void save(null)}>Clear</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
