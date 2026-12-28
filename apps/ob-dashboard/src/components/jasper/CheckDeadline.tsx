import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { Deadlines } from "../../../../cli/src/check-deadlines.ts";
import { updateDeadline } from "../../server/jasper/check-deadlines.ts";
import { StatusPill } from "./StatusPill.tsx";

export type DeadlineView = { deadlines?: Deadlines | null | undefined };
type Check = { id: string; label: string; pass: boolean };

export function CheckDeadline({ deadlines, check, className = "my-2" }: DeadlineView & { className?: string; check: Check }) {
  const row = deadlines?.rows[check.id];
  if (!deadlines || !row) return <p className="text-sm">Deadline unavailable</p>;
  if (check.pass && !row.due_on) return null;
  return <div className={className + " flex min-w-0 flex-wrap items-center gap-2"}>
    {row.due_on ? <span>Due {row.due_on}</span> : !deadlines.editable && <span>No due date</span>}
    {row.overdue && <StatusPill tone="hot">Overdue</StatusPill>}
    {deadlines.editable && <details className="min-w-0">
      <summary className="cursor-pointer">{row.due_on ? "Change due date" : "Set due date"}</summary>
      <Editor key={[deadlines.initiative, deadlines.release, deadlines.area].join("/")}
        target={deadlines} check={check} row={row} />
    </details>}
  </div>;
}

function Editor({ target, check, row }: { target: Deadlines; check: Check; row: Deadlines["rows"][string] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const [draft, setDraft] = useState<{ revision: number; date: string }>();
  const date = draft?.revision === row.revision ? draft.date : row.due_on ?? "";
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!pending && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) input.current?.focus();
    }
  }, [pending]);

  async function save(due_on: string | null) {
    restoreFocus.current = true;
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
  const button = "rounded border border-current/20 bg-current/5 px-3 py-2 disabled:opacity-50";
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-base">
    <input ref={input} aria-label={"Due date for " + check.label} type="date" value={date} disabled={pending}
      className="min-w-0 max-w-full rounded border border-current/20 bg-current/5 p-2"
      onChange={event => setDraft({ revision: row.revision, date: event.target.value })} />
    <button className={button} type="button" disabled={pending || !date || date === row.due_on} onClick={() => void save(date)}>Save</button>
    <button className={button} type="button" disabled={pending || !row.due_on} onClick={() => void save(null)}>Clear</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
