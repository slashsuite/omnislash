import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}
export function sha(bytes: string | Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
export function digest(value: unknown) {
  return sha(dump(value));
}

// Retain the JSON number category even when the binary float is integral.
class FloatValue {
  constructor(readonly value: number) {}
}
export function numeric(value: unknown) {
  return value instanceof FloatValue ? value.value : value;
}
export function integer(value: unknown): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && Number.isSafeInteger(value));
}
export function record(value: unknown): Record<string, unknown> {
  check(
    value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof FloatValue),
    "expected object",
  );
  return value as Record<string, unknown>;
}
export function array(value: unknown): unknown[] {
  check(Array.isArray(value), "expected array");
  return value;
}

export function compare(a: string, b: string) {
  const left = Array.from(a),
    right = Array.from(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const delta = left[i]!.codePointAt(0)! - right[i]!.codePointAt(0)!;
    if (delta) return delta;
  }
  return left.length - right.length;
}
function floatText(n: number) {
  check(Number.isFinite(n), "non-finite number");
  if (Object.is(n, -0)) return "-0.0";
  const abs = Math.abs(n);
  if (abs >= 1e16 || (abs !== 0 && abs < 1e-4)) return n.toExponential().replace(/e-([0-9])$/, "e-0$1");
  return Number.isInteger(n) ? n + ".0" : String(n);
}
export function dump(value: unknown): string {
  if (value instanceof FloatValue) return floatText(value.value);
  if (integer(value)) return String(value);
  if (typeof value === "number") return floatText(value);
  if (typeof value === "string") check(value.isWellFormed(), "invalid unicode");
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(dump).join(",") + "]";
  const obj = record(value);
  return (
    "{" +
    Object.keys(obj)
      .sort(compare)
      .map((k) => dump(k) + ":" + dump(obj[k]))
      .join(",") +
    "}"
  );
}

// Decode strings with the runtime, but see every key and number before coercion.
export function parse(source: string): unknown {
  let pos = 0;
  function take(re: RegExp) {
    re.lastIndex = pos;
    const token = re.exec(source)?.[0];
    if (token) pos = re.lastIndex;
    return token;
  }
  function space() {
    take(/[ \r\n\t]+/y);
  }
  function string() {
    const token = take(/"(?:[^"\\]|\\.)*"/y);
    check(token, "expected string");
    const s: string = JSON.parse(token);
    check(s.isWellFormed(), "invalid unicode");
    return s;
  }
  function value(): unknown {
    space();
    if (source[pos] === '"') return string();
    if (take(/\{/y)) {
      const obj: Record<string, unknown> = Object.create(null);
      space();
      if (take(/\}/y)) return obj;
      do {
        space();
        const key = string();
        check(!Object.hasOwn(obj, key), "duplicate JSON key");
        space();
        check(take(/:/y), "expected colon");
        obj[key] = value();
        space();
      } while (take(/,/y));
      check(take(/\}/y), "expected object end");
      return obj;
    }
    if (take(/\[/y)) {
      const items: unknown[] = [];
      space();
      if (take(/\]/y)) return items;
      do {
        items.push(value());
        space();
      } while (take(/,/y));
      check(take(/\]/y), "expected array end");
      return items;
    }
    const literal = take(/true|false|null/y);
    if (literal) return JSON.parse(literal);
    const token = take(/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y);
    check(token, "invalid JSON");
    const n = Number(token);
    if (!/[.eE]/.test(token)) return Number.isSafeInteger(n) ? n : BigInt(token);
    check(Number.isFinite(n), "non-finite number");
    return new FloatValue(n);
  }
  const result = value();
  space();
  check(pos === source.length, "trailing input");
  return result;
}
export function decode(bytes: Uint8Array) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
export function read(path: string) {
  return parse(decode(readFileSync(path)));
}
export function rows(bytes: Uint8Array) {
  const text = decode(bytes);
  return text === ""
    ? []
    : text
        .replace(/\r?\n$/, "")
        .split(/\r?\n/)
        .map((line) => record(parse(line)));
}
export function strip(s: string) {
  const whitespace = (c: string) => /\p{White_Space}/u.test(c) || (c >= "\x1c" && c <= "\x1f");
  let start = 0, end = s.length;
  while (start < end && whitespace(s[start]!)) start++;
  while (end > start && whitespace(s[end - 1]!)) end--;
  return s.slice(start, end);
}
export function valid(value: unknown): value is string {
  return (
    typeof value === "string" && !!strip(value) && !/<\||\|>|-----BEGIN |github_pat_|gh[pousr]_/.test(value)
  );
}
