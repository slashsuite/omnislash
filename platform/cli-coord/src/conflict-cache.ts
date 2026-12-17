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

export function conflictCache(common: string, repo: string, base: string, now: number) {
  const file = join(common, "ob-conflicts.json");
  function read(): Snapshot | undefined {
    try {
      if (statSync(file).size > maxBytes) return;
      const raw = readFileSync(file, "utf8");
      const data = raw.slice(64);
      if (digest(data) !== raw.slice(0, 64)) return;
      const { version, snapshot: s } = JSON.parse(data) as { version: number; snapshot: Snapshot };
      if (version !== policy || s.repo !== repo || s.base !== base || now < s.checked || now - s.reconciled >= 3600000) return;
      if (Object.keys(s.heads).length > 250 || Object.keys(s.rows).length > 250 || s.conflicts.length > 31125) return;
      return s;
    } catch {
      return;
    }
  }
  function save(snapshot?: Snapshot) {
    const temp = file + "." + randomUUID();
    try {
      const data = JSON.stringify({ version: policy, snapshot });
      if (!snapshot || Buffer.byteLength(data) + 64 > maxBytes) {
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
