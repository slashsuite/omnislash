import { readFileSync } from "node:fs";
import { parseSync, visitorKeys, type Node, type Comment, type Program } from "oxc-parser";
import { textRefs } from "./check-refs.ts";

const extension = /\.(?:[jt]sx?|[mc][jt]s)$/i;
const github = /^https:\/\/github\.com\/(?=[\w-]{1,39}\/)[A-Za-z\d]+(?:-[A-Za-z\d]+)*\/[\w.-]+\/issues\/[1-9]\d*$/;
const gitlab = /^https:\/\/gitlab\.com\/(?:[a-zA-Z0-9_][\w.-]*\/){2,}-\/issues\/[1-9]\d*$/;
const accessibility = "/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */";
const newline = /\r\n|[\r\n\u2028\u2029]/;

function documentation(raw: string) {
  if (!raw.startsWith("/**") || raw.startsWith("/***")) return false;
  const text = raw.slice(3, -2).split(newline).map(line => line.trim().replace(/^\*\s?/, "")).join("\n").trim();
  const words = text.replace(/\b(?:[a-z]+-\d+|ob \d+)\b/gi, token =>
    textRefs(token).length || /^(?:APP|XX)-/.test(token) ? "" : token);
  const beginning = words.replace(/^[^\p{L}@]+/u, "");
  return /\p{L}/u.test(words)
    && !/^(?:@todo\b|todo(?:\s*:|\s*$))/i.test(beginning)
    && !/^(?:TODO|todo)\b/.test(beginning)
    && !/@ts-(?:ignore|expect-error|nocheck|check)|oxlint-disable/i.test(text);
}

function blockPositions(program: Program, comments: Comment[], source: string) {
  const docs = new Set<number>();
  const directives = new Set<number>();
  const lists = new Set(["body", "params", "members", "properties", "elements", "elementTypes", "consequent"]);

  function visit(node: Node, inline = false) {
    inline ||= node.type === "JSXElement" || node.type === "JSXFragment"
      || node.type === "TSTypeParameterInstantiation" || node.type === "TSTemplateLiteralType"
      || node.type === "TemplateLiteral";
    if (node.type === "JSXExpressionContainer" && source.slice(node.start + 1, node.end - 1) === accessibility) {
      directives.add(node.start + 1);
    }
    for (const key of visitorKeys[node.type] ?? []) {
      const children = Reflect.get(node, key) as Node | (Node | null)[] | null;
      if (!Array.isArray(children)) {
        const assertion = key === "typeAnnotation" && (node.type === "TSAsExpression"
          || node.type === "TSTypeAssertion" || node.type === "TSSatisfiesExpression");
        if (children) visit(children, inline || assertion);
        continue;
      }
      const list = lists.has(key) || node.type === "TSUnionType" || node.type === "TSIntersectionType";
      for (const child of children) {
        if (!child) continue;
        const inlineParameter = key === "params" && child.start === node.start;
        if (!inline && list && !inlineParameter) docs.add(child.start);
        visit(child, inline);
      }
    }
  }
  visit(program);

  for (let i = comments.length - 1; i >= 0; i--) {
    const { start, end } = comments[i]!;
    const next = source.length - source.slice(end).trimStart().length;
    const member = source[next] === "|" || source[next] === "&"
      ? source.length - source.slice(next + 1).trimStart().length
      : next;
    if (docs.has(next) || docs.has(member)) docs.add(start);
  }
  return { docs, directives };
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
    const positions = comments.some(c => c.type === "Block")
      ? blockPositions(parsed.program, comments, source)
      : undefined;
    let header = true;
    let previous = 0;
    for (const comment of comments) {
      const { start, end, value } = comment;
      header &&= !source.slice(previous, start).trim();
      previous = end;
      const raw = source.slice(start, end);
      const url = value.trim();
      if ((github.test(url) || gitlab.test(url)) && !/\/\.{1,2}\//.test(url)) continue;
      const prefix = source.slice(lineStart(start), start);
      if (raw !== "// @vitest-environment happy-dom" && /@(?:vitest|jest)-environment\b/.test(raw)) {
        report(start, end, "invalid test environment directive");
        continue;
      }
      if (comment.type === "Line") {
        if (allowsLine(path, raw, prefix, header)) continue;
      } else {
        if (positions?.directives.has(start)) continue;
        if (!prefix.trim() && positions?.docs.has(start) && documentation(raw)
          && /^[^\S\r\n\u2028\u2029]*(?:[\r\n\u2028\u2029]|$)/.test(source.slice(end))) continue;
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
