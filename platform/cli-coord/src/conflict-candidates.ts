// A deletion plus an addition can be a rename, even across directories.
// Keep both raw paths and defer the whole pair to Git in that case.
export interface Changes {
  paths: string[];
  possibleRename: boolean;
}

export function changes(raw: string): Changes | null {
  if (raw.includes("\uFFFD")) return null;
  const fields = raw.split("\0");
  if (fields.pop() !== "" || fields.length % 2) return null;
  const paths: string[] = [];
  const kinds = new Set<string>();
  for (let i = 0; i < fields.length; i += 2) {
    const kind = fields[i]!;
    const path = fields[i + 1]!;
    if (!path || !/^[ADMT]$/.test(kind)) return null;
    kinds.add(kind);
    paths.push(path);
  }
  return { paths, possibleRename: kinds.has("A") && kinds.has("D") };
}

function prefixes(path: string): string[] {
  const result = [];
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) result.push(path.slice(0, i));
  return result;
}

/** Call only for diffs from the same proven merge base. */
export function independent(a: Changes | null, b: Changes | null): boolean {
  if (!a || !b || a.possibleRename || b.possibleRename) return false;
  const files = new Set(a.paths);
  const directories = new Set(a.paths.flatMap(prefixes));
  return !b.paths.some((p) => files.has(p) || directories.has(p) || prefixes(p).some((d) => files.has(d)));
}
