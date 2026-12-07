#!/usr/bin/env bun
// Usage:
//   bun scripts/check-refs.ts [--base <ref>]   what this branch adds over <ref> (default origin/main)
//   bun scripts/check-refs.ts --message <file> a commit message file (the commit-msg hook)
//   bun scripts/check-refs.ts --title <text>   a pull request title (CI)
//   bun scripts/check-refs.ts --body           a pull request body, from PR_BODY and PR_AUTHOR in the environment (CI)
//
// OmniSlash is public, so what a branch adds carries no tracker ref: a project prefix, a dash and digits
// in upper case, or "ob" and three or more digits. The check reads only what the branch adds: refs that are
// new to an added line (a ref the hunk's removed lines already carried is not new), added file paths, and the
// messages of the branch's own commits (merge commits are not read). Refs already on the base stay where they
// are. A generic example prefix (APP-12, XX-1) passes, so a fixture that needs a ref uses one of those. A line
// that must carry a real ref ends with a comment that says refs-allowed (in //, # or <!-- --> form); it is
// skipped and counted. Exits 1 naming each ref found, or 2 with a one-line hint when the base is missing.
//
// In an added file name under a test/ or docs/ directory the prefix is matched in any case, with or without the
// dash (a test file or screenshot named after its ticket). Elsewhere a name needs the upper case prefix and a
// dash, or two or more digits, so ac1-dashboard.png, ui2-dark.png and ss-1.png pass. A trailing .tmpl or
// .example is dropped before the extension, so install.ps1.tmpl reads as install. Only a plain extension (letters and
// digits) is dropped, so a ref in the extension place before .tmpl is still read.
//
// A commit message and a pull request body also carry no verdict line (State:, Gate: or Visual: at a line start): a
// verdict is recorded with `ob spinoff state`. A refs-allowed comment never excuses one. The body is read for verdict
// lines only, not refs, and Dependabot's is skipped: it quotes other projects' release notes. The rule comes from
// clean-repo.ts, which needs no install.

import { verdictLines } from "../platform/cli-coord/src/clean-repo.ts";

const PREFIXES = ["OS", "PS", "OB", "FL", "SS", "TK", "UI", "ST", "FS", "HK", "JH", "AC", "FC", "OMS", "TH", "BL"];
const TEXT_REF = new RegExp(`\\b(?:${PREFIXES.join("|")})-[0-9]+\\b|\\bob [0-9]{3,}\\b`, "g");
const NAME_REF = new RegExp(`(?<![a-z0-9])(${PREFIXES.join("|")})([-_]?)([0-9]+)(?![a-z0-9])`, "gi");
/** Path segments under which a file name is read with the full, any-case pattern. */
const BROAD_DIRS = new Set(["test", "docs"]);
const ALLOW = /(?:\/\/|#|<!--|\/\*)\s*refs-allowed\s*(?:-->|\*\/)?\s*$/;

/** `ref` is the tracker ref found, or the word of a verdict line (`State:`) when `kind` says so. */
export type Hit = { where: string; ref: string; kind?: "verdict" };
export type Result = { hits: Hit[]; allowed: number };

export function textRefs(text: string): string[] {
  return [...text.matchAll(TEXT_REF)].map((m) => m[0]);
}

/**
 * The refs in one path segment. \`broad\` (under test/ or docs/) reads every match; otherwise a match needs the
 * upper case prefix and a dash, or two or more digits.
 */
export function nameRefs(name: string, broad = true): string[] {
  return [...name.matchAll(NAME_REF)]
    .filter(([, prefix, sep, digits]) => broad || digits!.length >= 2 || (sep === "-" && prefix === prefix!.toUpperCase()))
    .map((m) => m[0]);
}

/** The refs on \`text\` that \`pool\` does not hold; each ref found in the pool is taken out of it, so it covers one. */
function newRefs(text: string, pool: string[]): string[] {
  return textRefs(text).filter((ref) => {
    const i = pool.indexOf(ref);
    if (i === -1) return true;
    pool.splice(i, 1);
    return false;
  });
}

/** The verdict line on one line of text, as a hit. */
function verdictHits(where: string, line: string): Hit[] {
  return verdictLines(line).map((l) => ({ where, ref: l.match, kind: "verdict" }));
}

/**
 * A commit message or PR title, for tracker refs and verdict lines. With \`fromEditor\` (the commit-msg hook, before git's cleanup) git's comment
 * lines and anything below the scissors line are not read; a stored message keeps them, so they are read there.
 * With \`allowMarker\` false (the title, which becomes the squash subject) a refs-allowed comment does not help.
 */
export function checkMessage(label: string, message: string, opts: { fromEditor?: boolean; allowMarker?: boolean } = {}): Result {
  const { fromEditor = false, allowMarker = true } = opts;
  const hits: Hit[] = [];
  let allowed = 0;
  const lines = message.split("\n");
  for (const [i, line] of lines.entries()) {
    if (fromEditor && /^# -+ >8 -+$/.test(line)) break;
    if (fromEditor && line.startsWith("#")) continue;
    const where = lines.length > 1 ? `${label} line ${i + 1}` : label;
    hits.push(...verdictHits(where, line));
    const refs = textRefs(line);
    if (refs.length === 0) continue;
    if (allowMarker && ALLOW.test(line)) {
      allowed++;
      continue;
    }
    for (const ref of refs) hits.push({ where, ref });
  }
  return { hits, allowed };
}

/** A pull request body, for verdict lines only. Dependabot's body is not read. */
export function checkBody(body: string, author: string): Result {
  if (author === "dependabot[bot]") return { hits: [], allowed: 0 };
  return { hits: body.split("\n").flatMap((line, i) => verdictHits(`pull request body line ${i + 1}`, line)), allowed: 0 };
}

/**
 * The added lines of a unified diff (\`git diff --unified=0\`), for refs new to them: a ref the same hunk's removed
 * lines already carried (an edit to a line that names one) is not new. Context lines are not read.
 */
export function checkDiff(diff: string): Result {
  const hits: Hit[] = [];
  let allowed = 0;
  let file = "";
  let line = 0;
  let header = false;
  let removed: string[] = [];
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) {
      header = true;
      continue;
    }
    if (header && text.startsWith("+++ ")) {
      file = text === "+++ /dev/null" ? "" : text.slice(4).replace(/^b\//, "");
      continue;
    }
    if (header && text.startsWith("--- ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      header = false;
      line = Number(hunk[1]);
      removed = [];
      continue;
    }
    if (text.startsWith("-")) {
      removed.push(...textRefs(text));
    } else if (text.startsWith("+")) {
      const refs = newRefs(text, removed);
      if (refs.length > 0) {
        if (ALLOW.test(text)) allowed++;
        else for (const ref of refs) hits.push({ where: `${file}:${line}`, ref });
      }
      line++;
    } else if (text.startsWith(" ")) {
      line++;
    }
  }
  return { hits, allowed };
}

/** Added file paths. A directory that already exists on the base is not read again. */
export function checkPaths(paths: string[], baseDirs: Set<string>): Hit[] {
  const hits: Hit[] = [];
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const broad = parts.slice(0, i).some((p) => BROAD_DIRS.has(p));
      const prefix = parts.slice(0, i + 1).join("/");
      if (i < parts.length - 1 && baseDirs.has(prefix)) continue;
      const name = i === parts.length - 1 ? parts[i]!.replace(/\.(?:tmpl|example)$/, "").replace(/\.[A-Za-z0-9]+$/, "") : parts[i]!;
      for (const ref of nameRefs(name, broad)) hits.push({ where: `${path} (file name)`, ref });
    }
  }
  return hits;
}

/** A base ref that does not resolve: the CLI prints its message as one line, not a stack. */
export class MissingBaseError extends Error {}

function git(cwd: string, args: string[]): string {
  // quotePath off: a non-ASCII path comes back as itself, not as a quoted octal escape.
  const r = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString();
}

/** Everything a branch adds over \`base\`: added lines, added paths and its own commit messages. */
export function checkRange(cwd: string, base: string): Result {
  const resolved = Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `${base}^{commit}`], { cwd, stdout: "pipe", stderr: "pipe" });
  if (resolved.exitCode !== 0) {
    const fetch = base.startsWith("origin/") ? `git fetch origin ${base.slice("origin/".length)}` : "git fetch";
    throw new MissingBaseError(`${base} is not in this clone: run ${fetch} and check again`);
  }
  const mergeBase = git(cwd, ["merge-base", base, "HEAD"]).trim();
  const diff = checkDiff(git(cwd, ["diff", "--unified=0", "--no-color", "--no-ext-diff", mergeBase, "HEAD"]));
  const added = git(cwd, ["diff", "--name-only", "--diff-filter=A", "--no-renames", mergeBase, "HEAD"])
    .split("\n")
    .filter(Boolean);
  const baseDirs = new Set(git(cwd, ["ls-tree", "-r", "-d", "--name-only", mergeBase]).split("\n").filter(Boolean));
  const hits = [...diff.hits, ...checkPaths(added, baseDirs)];
  let allowed = diff.allowed;
  const log = git(cwd, ["log", "--no-merges", "--format=%h%x00%B%x01", `${base}..HEAD`]);
  for (const entry of log.split("\x01")) {
    const [sha, body] = entry.replace(/^\n/, "").split("\x00");
    if (!sha || body === undefined) continue;
    const r = checkMessage(`commit ${sha}`, body.trimEnd());
    hits.push(...r.hits);
    allowed += r.allowed;
  }
  return { hits, allowed };
}

function report(result: Result, what: string, looked = "tracker refs or verdict lines"): number {
  if (result.allowed > 0) console.log(`skipped ${result.allowed} line(s) marked refs-allowed`);
  if (result.hits.length === 0) {
    console.log(`ok: no ${looked} in ${what}`);
    return 0;
  }
  for (const hit of result.hits) console.error(`FAIL ${hit.where}: ${hit.kind === "verdict" ? "verdict line" : "tracker ref"} ${hit.ref}`);
  if (result.hits.some((hit) => hit.kind === "verdict")) {
    console.error("This repo is public: take the verdict line out and record the verdict with `ob spinoff state`. A refs-allowed comment does not excuse it.");
  }
  if (result.hits.every((hit) => hit.kind === "verdict")) return 1;
  console.error(
    "This repo is public: name the change by what it does. Use a generic example (APP-12) in a fixture, or end a line that must carry a real ref with a refs-allowed comment.",
  );
  return 1;
}

if (import.meta.main) {
  const [flag, value] = Bun.argv.slice(2);
  let code: number;
  if (flag === "--message" && value) {
    code = report(checkMessage("commit message", await Bun.file(value).text(), { fromEditor: true }), "the commit message");
  } else if (flag === "--title" && value !== undefined) {
    code = report(checkMessage("pull request title", value, { allowMarker: false }), "the pull request title");
  } else if (flag === "--body" && process.env.PR_BODY !== undefined) {
    code = report(checkBody(process.env.PR_BODY, process.env.PR_AUTHOR ?? ""), "the pull request body", "verdict lines");
  } else if (flag === undefined || (flag === "--base" && value)) {
    const base = value ?? "origin/main";
    try {
      code = report(checkRange(process.cwd(), base), `what this branch adds over ${base}`);
    } catch (err) {
      if (!(err instanceof MissingBaseError)) throw err;
      console.error(`check-refs: ${err.message}`);
      code = 2;
    }
  } else {
    console.error("usage: bun scripts/check-refs.ts [--base <ref> | --message <file> | --title <text> | --body (reads PR_BODY and PR_AUTHOR)]");
    code = 2;
  }
  process.exit(code);
}
