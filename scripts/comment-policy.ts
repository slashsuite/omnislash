import { readFileSync } from "node:fs";
import { parseSync, Visitor } from "oxc-parser";
import { textRefs } from "./check-refs.ts";

const extension = /\.(?:[jt]sx?|[mc][jt]s)$/i;
const issue = /^https:\/\/(?:github\.com\/[\w-]+\/[\w.-]+\/issues|gitlab\.com\/(?:[\w.-]+\/){2,}-\/issues)\/[1-9]\d*$/;
const accessibility = "/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */";
const newline = /\r\n|[\r\n\u2028\u2029]/;

function documentation(raw: string) {
  if (!raw.startsWith("/**") || raw.startsWith("/***")) return false;
  const text = raw.slice(3, -2).split(newline).map(line => line.trim().replace(/^\*\s?/, "")).join("\n").trim();
  return /\p{L}/u.test(text)
    && !/^(?:@?todo\b|#?(?:(?:[a-z]+-\d+|ob \d+)[\s.,;:!#-]*)+$)/i.test(text)
    && !/@ts-(?:ignore|expect-error|nocheck|check)\b|oxlint-disable/i.test(text);
}

type Finding = { start: number; end: number; line: number; column: number; reason: string };

/** Ranges are half-open UTF-16 offsets. Diagnostic lines and columns start at one. */
export function checkComments(path: string, source: string): Finding[] {
  const findings: Finding[] = [];
  const starts = [0];
  for (const match of source.matchAll(new RegExp(newline, "g"))) starts.push(match.index + match[0].length);
  let line = 0;
  function lineStart(offset: number) {
    while (line && starts[line]! > offset) line--;
    while (starts[line + 1]! <= offset) line++;
    return starts[line]!;
  }
  function report(start: number, end: number, reason: string) {
    const column = start - lineStart(start) + 1;
    findings.push({ start, end, line: line + 1, column, reason });
  }

  try {
    const parsed = parseSync(path, source);
    for (const error of parsed.errors) {
      const label = error.labels[0];
      report(label?.start ?? 0, label?.end ?? 0, "syntax error");
    }
    if (findings.length) return findings;

    const comments = parsed.comments;
    const jsx: { start: number; end: number }[] = [];
    if (comments.some(c => c.type === "Block") && /\.[jt]sx?$/i.test(path)) {
      new Visitor({
        JSXExpressionContainer(node) { jsx.push(node); },
        JSXOpeningElement(node) { jsx.push(node); },
      }).visit(parsed.program);
    }
    let codeEnd = source.length;
    for (let i = comments.length - 1; i >= 0; i--) {
      const comment = comments[i]!;
      if (source.slice(comment.end, codeEnd).trim()) break;
      codeEnd = comment.start;
    }
    let header = true;
    let previous = 0;
    for (const comment of comments) {
      const { start, end, value } = comment;
      header &&= !source.slice(previous, start).trim();
      previous = end;
      const raw = source.slice(start, end);
      const url = value.trim();
      if (issue.test(url) && !/\/\.{1,2}\//.test(url)) continue;
      const prefix = source.slice(lineStart(start), start);
      if (comment.type === "Line") {
        if (allowsLine(path, raw, prefix, header)) continue;
      } else {
        const container = jsx.findLast(node => node.start < start && end < node.end);
        if (container && raw === accessibility && source.slice(container.start, container.end) === "{" + raw + "}") continue;
        if (!container && !prefix.trim() && documentation(raw) && end < codeEnd) continue;
      }
      report(start, end, "comment is not documentation, an issue URL or an allowed directive");
    }
  } catch {
    report(0, 0, "parser failed");
  }
  return findings;
}

function allowsLine(path: string, raw: string, prefix: string, header: boolean) {
  if (raw === "// refs-allowed") return textRefs(prefix).length > 0;
  if (prefix.trim()) return false;
  if (raw === "// @vitest-environment happy-dom") return header && /\.vitest\.[jt]sx?$/.test(path);
  if (raw === '/// <reference lib="dom.asynciterable" />') return header;
  return /^\/\/ @ts-expect-error (?=\S).*\p{L}/u.test(raw)
    || /^\/\/ oxlint-disable-next-line (?:no-control-regex|react\/purity)(?: -- \S.*)?$/.test(raw);
}

function main(paths: string[]) {
  if (!paths.length) {
    const git = Bun.spawnSync(["git", "ls-files", "-z"], { stderr: "pipe" });
    if (!git.success) throw new Error();
    paths = git.stdout.toString().split("\0").filter(path => extension.test(path));
  }
  for (const path of paths) {
    try {
      for (const { line, column, reason } of checkComments(path, readFileSync(path, "utf8"))) {
        console.error(`${path}:${line}:${column}: ${reason}`);
        process.exitCode = 1;
      }
    } catch {
      console.error(`${path}:1:1: cannot read file`);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) {
  try {
    main(Bun.argv.slice(2));
  } catch {
    console.error(".:1:1: git ls-files failed");
    process.exitCode = 1;
  }
}
