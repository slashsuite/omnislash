import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ItemDetail } from "./types.ts";

interface Block {
  type: string;
  depth?: number;
  position: { start: { offset: number }; end: { offset: number } };
  value?: string;
  children?: Block[];
}

// Use the renderer's own GFM parser. Only root children can delimit sections.
// Offsets refer to the original string, including CRLF and fenced examples.
function blocks(body: string) {
  const result: Block[] = [];
  Markdown({ children: body, remarkPlugins: [remarkGfm, () => (tree: unknown) => {
    const root = tree as { children: Block[] };
    result.push(...root.children);
    root.children = [];
  }] });
  return result;
}

function headingText(node: Block): string {
  return node.value ?? node.children?.map(headingText).join("") ?? "";
}

export function ticketSummary(body: string) {
  const document = blocks(body);
  const start = (b: Block) => b.position.start.offset;
  const end = (b: Block) => b.position.end.offset;
  const name = (b: Block) => headingText(b).trim().toLowerCase();
  const notes = [...body.matchAll(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] /gm)]
    .filter(m => !document.some(n => {
      if (start(n) > m.index || end(n) <= m.index) return false;
      // A note appended directly below a table parses as a single-cell row.
      // GFM omits a final empty cell. An unescaped closing pipe still marks a row.
      if (n.type === "table") return n.children?.some(row => {
        if (start(row) !== m.index) return false;
        return (row.children?.length ?? 0) > 1 || /[^\\](?:\\\\)*\|[ \t]*$/.test(body.slice(start(row), end(row)));
      });
      return n.type === "code" || n.type === "html";
    }));
  // Appended notes are a separate feed. A note can continue the last Markdown
  // paragraph or contain its own headings, so parse the original on its own.
  const originalEnd = notes[0]?.index ?? body.length;
  const original = body.slice(0, originalEnd);
  const nodes = notes.length ? blocks(original) : document;
  const drilled: string[] = [];
  const success: string[] = [];
  const scope: string[] = [];
  const rest: [number, number][] = [];
  let purpose: Block | undefined;
  let next = "";
  let fallback: Block | undefined;
  let cursor = 0;
  let section = "";
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (start(node) < cursor) continue;
    if (node.type === "heading") {
      section = name(node);
      const technical = section === "drilled";
      const criteria = /^(done when|acceptance criteria|success criteria|completion criteria|what success looks like)$/.test(section);
      if (!technical && !criteria && section !== "scope") continue;
      const boundary = nodes.slice(i + 1).find(b => b.depth && (b.depth <= node.depth! || (!technical && name(b) === "drilled")));
      const limit = boundary ? start(boundary) : original.length;
      rest.push([cursor, start(node)]);
      if (original.slice(end(node), limit).trim()) {
        (technical ? drilled : criteria ? success : scope).push(original.slice(start(node), limit));
      }
      cursor = limit;
      continue;
    }
    if (node.type !== "paragraph") continue;
    const paragraph = original.slice(start(node), end(node)).trim();
    if (!paragraph) continue;
    if (/^(summary|outcome|purpose)$/.test(section)) purpose ??= node;
    else if (/^next( step)?$/.test(section)) next ||= paragraph;
    else fallback ??= node;
  }
  rest.push([cursor, original.length]);
  const preview = purpose ?? fallback;
  const first = preview ? original.slice(start(preview), end(preview)).trim() : "";
  const definitions = nodes.filter(n => n.type === "definition").map(n => body.slice(start(n), end(n))).join("\n");
  const notesBody = body.slice(originalEnd);
  const latest = notes.at(-1);
  // Only remove a leading preview by its parsed position. An earlier code
  // example may start with the same text as the chosen paragraph.
  const previous = preview && nodes[nodes.indexOf(preview) - 1];
  const heading = previous?.type === "heading" && preview === purpose ? previous : undefined;
  const remaining = rest.map(([from, to]) => {
    if (preview && first.length <= 260 && start(preview) >= from && end(preview) <= to) {
      const prefix = original.slice(from, start(heading ?? preview));
      if (!prefix.trim()) return original.slice(end(preview), to);
    }
    return original.slice(from, to);
  }).join("\n\n").replace(/^(?:[ \t]*\r?\n)+/, "");
  return {
    purpose: first, next, drilled, success, scope, definitions, remaining: remaining.trim() ? remaining : "", notesBody,
    update: latest && body.slice(latest.index).split(/\r?\n/)[0],
  };
}

export function label(value: string) {
  return value.replaceAll("_", " ").replace(/^./, s => s.toUpperCase());
}

// Both feeds are newest first, with the same event-id tie break. Replace matching
// events one for one, keeping the relative order of other events in the same ms.
export function activity(detail: ItemDetail) {
  const decisions = [...(detail.decisions ?? [])];
  const describe = (d: typeof decisions[number]) => ({
    ts: d.ts, actor: d.who,
    text: (d.kind === "priority" ? "Priority · " : "") + label(d.from) + " → " + label(d.to),
    reason: [d.note, d.event, d.spinoff_row == null ? null : "Run " + d.spinoff_row].filter(Boolean).join(" · "),
  });
  const rows = detail.events.map(e => {
    const index = e.source === "ob" ? decisions.findIndex(d => d.ts === e.ts &&
      e.type === (d.kind === "priority" ? "priority_change" : "transition")) : -1;
    if (index >= 0) return describe(decisions.splice(index, 1)[0]!);
    return { ts: e.ts, actor: e.actor, text: label(e.type ?? e.source ?? "Event"), reason: [e.source, e.cause].filter(Boolean).join(" · ") };
  });
  return [...rows, ...decisions.map(describe)].sort((a, b) => b.ts.localeCompare(a.ts));
}
