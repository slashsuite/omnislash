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
  const beginning = words.replace(/^[^\p{L}@]+/u, "");
  return /\p{L}/u.test(words)
    && !/^(?:@todo\b|todo(?:\s*:|\s*$))/i.test(beginning)
    && !/^(?:TODO|todo)\b/.test(beginning)
    && !/@ts-(?:ignore|expect-error|nocheck|check)\b|oxlint-disable/i.test(text);
}

function blockPositions(program: Program, comments: Comment[], source: string) {
  const argumentsAt = new Set<number>();
  const directives = new Set<number>();
  const excluded: { start: number; end: number }[] = [];
  function excludeArguments(node: { arguments: { start: number }[] }) {
    for (const argument of node.arguments) argumentsAt.add(argument.start);
  }
  function between(left: { end: number }, right: { start: number }) {
    excluded.push({ start: left.end, end: right.start });
  }
  function operand(node: { start: number; argument: { start: number } }) {
    excluded.push({ start: node.start, end: node.argument.start });
  }
  new Visitor({
    UnaryExpression: operand,
    AwaitExpression: operand,
    SpreadElement: operand,
    ParenthesizedExpression(node) {
      excluded.push({ start: node.start, end: node.expression.start });
    },
    BinaryExpression: node => between(node.left, node.right),
    LogicalExpression: node => between(node.left, node.right),
    AssignmentExpression: node => between(node.left, node.right),
    MemberExpression: node => between(node.object, node.property),
    ConditionalExpression(node) {
      between(node.test, node.consequent);
      between(node.consequent, node.alternate);
    },
    VariableDeclarator(node) {
      if (node.init) between(node.id, node.init);
    },
    CallExpression: excludeArguments,
    NewExpression: excludeArguments,
    ImportExpression(node) { argumentsAt.add(node.source.start); },
    JSXElement(node) { excluded.push(node); },
    JSXFragment(node) { excluded.push(node); },
    JSXExpressionContainer({ start, end }) {
      if (source.slice(start + 1, end - 1) === accessibility) directives.add(start + 1);
    },
  }).visit(program);

  const docs = new Set<number>();
  let next = source.length;
  for (let i = comments.length - 1; i >= 0; i--) {
    const { start, end, type } = comments[i]!;
    const token = source.length - source.slice(end).trimStart().length;
    if (token !== comments[i + 1]?.start) next = token;
    if (type !== "Block" || next === source.length || argumentsAt.has(next)) continue;
    if (")]},;".includes(source[next]!)) continue;
    if (!excluded.some(node => node.start <= start && end <= node.end)) docs.add(start);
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
