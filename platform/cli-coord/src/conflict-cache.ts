import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Changes } from "./conflict-candidates.ts";

const policy = 1;
const maxBytes = 16 * 1024 * 1024;
const digest = (data: string) => createHash("sha256").update(data).digest("hex");

// Complete snapshot: every eligible ordered row pair absent from conflicts
// was clean. Never publish a partial scan. Row keys include head and all
// same-build inputs, so an eligibility change also invalidates the pair.
export interface Snapshot {
  repo: string;
  base: string;
  reconciled: number;
  checked: number;
  heads: Record<string, { landed: boolean; changes: Changes | null }>;
  rows: Record<number, string>;
  conflicts: Array<{ a: number; b: number; files: string[] }>;
}

type Entry = [team: string | null, snapshot: Snapshot];

// A tick visits teams separately. Keep their latest scans together under
// one checkout-wide limit, most recently checked first.
function fits(entries: Entry[]): boolean {
  let heads = 0, rows = 0, pairs = 0;
  for (const [, s] of entries) {
    heads += Object.keys(s.heads).length;
    rows += Object.keys(s.rows).length;
    pairs += s.conflicts.length;
  }
  return heads <= 250 && rows <= 250 && pairs <= 31125;
}

export function conflictCache(common: string, repo: string, base: string, now: number, team: string | null, config: string) {
  const settings = digest(config);
  let others: Entry[] = [];
  const file = join(common, "ob-conflicts.json");
  function read(): Snapshot | undefined {
    try {
      if (statSync(file).size > maxBytes) return;
      const raw = readFileSync(file, "utf8");
      const data = raw.slice(64);
      if (digest(data) !== raw.slice(0, 64)) return;
      const { version, entries, settings: saved } = JSON.parse(data) as { version: number; entries: Entry[]; settings: string };
      if (version !== policy || saved !== settings || !Array.isArray(entries) || entries.length > 250 || !fits(entries)) return;
      const current = entries.filter(([,s]) => s.repo === repo && s.base === base && now >= s.checked && now - s.reconciled < 3600000);
      others = current.filter(([scope]) => scope !== team);
      return current.find(([scope]) => scope === team)?.[1];
    } catch {
      return;
    }
  }
  function save(snapshot?: Snapshot) {
    const temp = file + "." + randomUUID();
    try {
      const entries: Entry[] = snapshot && Object.keys(snapshot.heads).length ? [[team, snapshot], ...others] : others;
      while (!fits(entries)) entries.pop();
      const data = JSON.stringify({ version: policy, entries, settings });
      if (!entries.length || Buffer.byteLength(data) + 64 > maxBytes) {
        unlinkSync(file);
        return;
      }
      writeFileSync(temp, digest(data) + data, { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } catch {
      // A read-only checkout still supports exhaustive checks.
      try { unlinkSync(temp); } catch { /* no temporary file */ }
    }
  }
  return { read, save };
}
