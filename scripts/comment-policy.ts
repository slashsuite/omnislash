import { readFileSync } from "node:fs";
import { parseSync, Visitor, type Comment, type Program } from "oxc-parser";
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
  const beginning = text.replace(/^[^\p{L}@]+/u, "");
  return /\p{L}/u.test(words)
    && !/^(?:@todo\b|todo(?:\s*:|\s*$))/i.test(beginning)
    && !/^(?:TODO|todo)\b/.test(beginning)
    && !/@ts-(?:ignore|expect-error|nocheck|check)\b|oxlint-disable/i.test(text);
}

function blockPositions(program: Program, comments: Comment[], source: string) {
  const starts = new Set<number>();
  const directives = new Set<number>();
  let jsxDepth = 0;
  function members(nodes: readonly { start: number }[]) {
    if (!jsxDepth) for (const node of nodes) starts.add(node.start);
  }
  new Visitor({
    Program: node => members(node.body),
    BlockStatement: node => members(node.body),
    FunctionDeclaration: node => members(node.params),
    FunctionExpression: node => members(node.params),
    ArrowFunctionExpression: node => members(node.params),
    TSFunctionType: node => members(node.params),
    TSMethodSignature: node => members(node.params),
    TSUnionType: node => members(node.types),
    TSIntersectionType: node => members(node.types),
    ClassBody: node => members(node.body),
    StaticBlock: node => members(node.body),
    SwitchCase: node => members(node.consequent),
    ObjectExpression: node => members(node.properties),
    TSInterfaceBody: node => members(node.body),
    TSModuleBlock: node => members(node.body),
    TSTypeLiteral: node => members(node.members),
    TSEnumBody: node => members(node.members),
    JSXExpressionContainer({ start, end }) {
      if (source.slice(start + 1, end - 1) === accessibility) directives.add(start + 1);
    },
    JSXElement() { jsxDepth++; },
    "JSXElement:exit"() { jsxDepth--; },
    JSXFragment() { jsxDepth++; },
    "JSXFragment:exit"() { jsxDepth--; },
  }).visit(program);

  for (let i = comments.length - 1; i >= 0; i--) {
    const { start, end } = comments[i]!;
    const next = source.length - source.slice(end).trimStart().length;
    const member = source[next] === "|" || source[next] === "&"
      ? source.length - source.slice(next + 1).trimStart().length
      : next;
    if (starts.has(next) || starts.has(member)) starts.add(start);
  }
  return { docs: starts, directives };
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
        if (!prefix.trim() && positions?.docs.has(start) && documentation(raw)) continue;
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
