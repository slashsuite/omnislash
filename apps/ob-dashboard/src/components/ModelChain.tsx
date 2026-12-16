import { Button } from "@slashsuite/ui-react";
import { modelGroups, move, nextModel } from "../lib/favorites.ts";

export function ModelSelect({
  label,
  value,
  favourites,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  favourites: readonly string[];
  onChange: (model: string) => void;
  disabled?: boolean | undefined;
}) {
  const { groups, selected } = modelGroups(favourites, value);
  return (
    <select aria-label={label} value={selected ?? value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {!selected && (
        <option value={value} disabled={!value}>
          {value ? `${value} (not a favourite)` : "Pick a model"}
        </option>
      )}
      {[...groups].map(([provider, ids]) => (
        <optgroup key={provider} label={provider}>
          {ids.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export function ModelChain({
  name,
  chain,
  favourites,
  efforts,
  levels,
  onChange,
  disabled,
}: {
  name: string;
  chain: readonly string[];
  favourites: readonly string[];
  efforts: readonly (string | null)[];
  levels: readonly string[];
  onChange: (chain: string[], efforts: (string | null)[]) => void;
  disabled?: boolean;
}) {
  const rows = chain.map((model, i) => ({ model, effort: efforts[i] ?? null }));
  const update = (next: typeof rows) =>
    onChange(
      next.map((r) => r.model),
      next.map((r) => r.effort),
    );
  const add = nextModel(favourites, chain);
  return (
    <>
      {rows.map((row, i) => {
        const n = `model ${i + 1} for ${name}`;
        const patch = (change: Partial<typeof row>) => update(rows.map((r, j) => (i === j ? { ...r, ...change } : r)));
        return (
          <div className="model-step" key={i}>
            <span>{i ? `Fallback ${i}` : "Primary"}</span>
            <ModelSelect
              label={`Model ${i + 1} for ${name}`}
              value={row.model}
              favourites={favourites}
              onChange={(model) => patch({ model })}
              disabled={disabled}
            />

            <select
              aria-label={`Effort for ${n}`}
              disabled={disabled}
              value={row.effort ?? ""}
              onChange={(e) => patch({ effort: e.target.value || null })}
            >
              <option value="">Default</option>
              {levels.map((level) => (
                <option key={level}>{level}</option>
              ))}
            </select>
            <div className="model-tools">
              {([-1, 1] as const).map((by) => (
                <button
                  key={by}
                  aria-label={`Move ${n} ${by === 1 ? "down" : "up"}`}
                  disabled={disabled || !rows[i + by]}
                  onClick={() => update(move(rows, i, by))}
                >
                  {by === 1 ? "↓" : "↑"}
                </button>
              ))}
              <button
                aria-label={`Remove ${n}`}
                disabled={disabled || rows.length === 1}
                onClick={() => update(rows.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </div>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="outline"
        aria-label={`Add a model to ${name}`}
        disabled={disabled || !add}
        onClick={() => update([...rows, { model: add, effort: null }])}
      >
        ＋ Add fallback
      </Button>
    </>
  );
}
