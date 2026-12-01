/** Strip `user:pass@` userinfo from any URL embedded in the string (keeps the host). */
export function stripUrlCredentials(s: string): string {
  return s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1[redacted-creds]@");
}
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
// ---------------------------------------------------------------------------
// Deterministic block-style YAML emitter.
//
// Bun.YAML.stringify emits flow style ({a: 1,b: [x]}) — useless for diffs — so
// we emit clean block YAML ourselves. Round-tripped in tests
// (YAML.parse(toYaml(x)) deep-equals x) to guarantee fidelity.
// ---------------------------------------------------------------------------

function needsQuote(s: string): boolean {
  if (s === "") return true;
  if (/^\s|\s$/.test(s)) return true;
  if (/[:#[\]{}&*!|>'"%@`,]/.test(s)) return true;
  if (/^[-?]/.test(s)) return true;
  if (/^(true|false|null|yes|no|on|off|~)$/i.test(s)) return true;
  if (s.trim() !== "" && !Number.isNaN(Number(s))) return true;
  return false;
}

function scalarInline(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "[]"; // only reached for an empty array
  if (isPlainObject(v)) return "{}"; // only reached for an empty map
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : JSON.stringify(String(v));
  const s = String(v);
  return needsQuote(s) ? JSON.stringify(s) : s;
}

function scalarKey(k: string): string {
  return needsQuote(k) ? JSON.stringify(k) : k;
}

function emitMap(obj: Record<string, unknown>, indent: number): string[] {
  const pad = "  ".repeat(indent);
  const keys = Object.keys(obj);
  if (keys.length === 0) return [`${pad}{}`];
  const lines: string[] = [];
  for (const k of keys) {
    const child = obj[k];
    const key = `${pad}${scalarKey(k)}:`;
    if (isPlainObject(child) && Object.keys(child).length > 0) {
      lines.push(key);
      lines.push(...emitMap(child, indent + 1));
    } else if (Array.isArray(child) && child.length > 0) {
      lines.push(key);
      lines.push(...emitArray(child, indent)); // items sit at the key's indent (valid YAML)
    } else {
      lines.push(`${key} ${scalarInline(child)}`);
    }
  }
  return lines;
}

function emitArray(arr: unknown[], indent: number): string[] {
  const pad = "  ".repeat(indent);
  const lines: string[] = [];
  for (const item of arr) {
    if (isPlainObject(item) && Object.keys(item).length > 0) {
      const block = emitMap(item, indent + 1);
      const [first = "", ...rest] = block;
      lines.push(`${pad}- ${first.slice((indent + 1) * 2)}`);
      lines.push(...rest);
    } else if (Array.isArray(item) && item.length > 0) {
      const block = emitArray(item, indent + 1);
      const [first = "", ...rest] = block;
      lines.push(`${pad}- ${first.slice((indent + 1) * 2)}`);
      lines.push(...rest);
    } else {
      lines.push(`${pad}- ${scalarInline(item)}`);
    }
  }
  return lines;
}
