import { Button } from "@slashsuite/ui-react";
import { useState, type ReactNode } from "react";
import { mergeNext, splitAt, type DraftRange } from "../lib/ranges.ts";

export function ModelRow({
  name,
  title,
  purpose,
  summary,
  local,
  children,
}: {
  name: string;
  title: string;
  purpose: string;
  summary: ReactNode;
  local?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <article aria-label={name}>
      <button className="model-head" aria-expanded={open} disabled={!children} onClick={() => setOpen(!open)}>
        <span>
          <strong>{title}</strong>
          <small>{purpose}</small>
        </span>
        <span>
          {summary}
          {local && <small className="text-amber-700">Local override on this host · {local}</small>}
        </span>
        {children && <span>{open ? "Close" : "Edit"}</span>}
      </button>
      {open && <div className="model-body">{children}</div>}
    </article>
  );
}

export function ModelRanges<T>({
  rows,
  name,
  change,
  summary,
  local,
  edit,
}: {
  rows: DraftRange<T>[];
  name: string;
  change: (rows: DraftRange<T>[]) => void;
  summary: (value: T) => ReactNode;
  local: (row: DraftRange<T>) => ReactNode;
  edit: (value: T, put: (value: T) => void, label: string) => ReactNode;
}) {
  const [error, setError] = useState("");
  const apply = (result: string | DraftRange<T>[]) => {
    if (typeof result === "string") return setError(result);
    setError("");
    change(result);
  };
  return (
    <>
      {rows.map((row, i) => {
        const label = `${name} row ${i + 1}`;
        const patch = (changes: Partial<DraftRange<T>>) => apply(rows.map((r, j) => (i === j ? { ...r, ...changes } : r)));
        return (
          <ModelRow
            key={label}
            name={label}
            title={`Score ${row.from}–${row.to}`}
            purpose={name === "builder" ? "Build tickets" : "Review changes"}
            summary={summary(row.value)}
            local={local(row)}
          >
            {edit(row.value, (value) => patch({ value }), label)}
            <div className="model-tools">
              {(["from", "to"] as const).map((key) => (
                <label key={key}>
                  {key === "from" ? "From" : "To"}{" "}
                  <input
                    size={2}
                    inputMode="numeric"
                    aria-label={`${key === "from" ? "From" : "To"}, ${label}`}
                    value={row[key]}
                    onChange={(e) => patch({ [key]: e.target.value })}
                  />
                </label>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  apply(splitAt(rows, i, String(new FormData(e.currentTarget).get("at"))));
                }}
              >
                <label>
                  Split at{" "}
                  <input
                    size={2}
                    key={`${row.from}-${row.to}`}
                    name="at"
                    inputMode="numeric"
                    aria-label={`Split ${label} at`}
                    defaultValue={Math.ceil((Number(row.from) + Number(row.to)) / 2)}
                  />
                </label>
                <Button size="sm" variant="outline" type="submit" aria-label={`Split ${label}`} disabled={row.from === row.to}>
                  Split
                </Button>
              </form>
              {i < rows.length - 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Merge ${label} with next`}
                  onClick={() => apply(mergeNext(rows, i))}
                >
                  Merge with next
                </Button>
              )}
            </div>
          </ModelRow>
        );
      })}
      {error && (
        <p className="text-amber-700" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
