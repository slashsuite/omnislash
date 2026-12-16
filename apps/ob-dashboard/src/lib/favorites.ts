// OS-240: the options of the Models page's model dropdowns. They are Jacobus's T3 favourites as `ob models
// sync-favorites` last stored them (`<provider>:<model>`). A stored model that is not one of them is still offered,
// marked, so a chain that names it shows what it runs and saves it back unchanged.

function match(favourites: readonly string[], value: string) {
  if (value.includes(":")) return favourites.find((m) => m === value);
  const matches = favourites.filter((m) => m.slice(m.indexOf(":") + 1) === value);
  return matches.length === 1 ? matches[0] : undefined;
}

export function modelGroups(favourites: readonly string[], value: string) {
  const groups = new Map<string, string[]>();
  for (const id of favourites) {
    const provider = id.split(":")[0]!;
    const group = groups.get(provider) ?? [];
    group.push(id);
    groups.set(provider, group);
  }
  return { groups, selected: match(favourites, value) };
}

/** A chain's text (`a, b`) as its entries. */
export function chainOf(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The model a new chain row starts on: the first favourite the chain does not hold yet, else none. */
export function nextModel(favourites: readonly string[], chain: readonly string[]): string {
  const used = new Set(chain.map((id) => match(favourites, id)));
  return favourites.find((m) => !used.has(m)) ?? "";
}

/** `chain` with entry `i` moved by `by` (-1 up, +1 down); unchanged at either end. */
export function move<T>(chain: readonly T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (j < 0 || j >= chain.length) return [...chain];
  const next = [...chain];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}
