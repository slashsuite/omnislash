import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { parsePayload, type EventRow } from "./events.ts";
import type { ItemDetail } from "./detail.ts";

type Pr = ItemDetail["prs"][number];
const repo = "([a-zA-Z0-9][a-zA-Z0-9-]*/(?!\\.{1,2}(?:/|#|$))[a-zA-Z0-9._-]+)";
const pull = new RegExp(`^https://github\\.com/${repo}/pull/([1-9]\\d*)$`);
const label = new RegExp(`^(?:${repo}#|#?)([1-9]\\d*)$`);
const remote = new RegExp(`^(?:https://github\\.com/|git@github\\.com:)${repo}$`);

function summaryLink(note: unknown, projectRepo: string | undefined): string | undefined {
  if (typeof note !== "string") return;
  const summary = note.trim().split(/\r?\n\s*\r?\n/, 1)[0]!;
  if (/\b(?:tier-fit|no[- ](?:code|pr)|without (?:code|a pr))\b/i.test(summary)) return;
  const refs = summary.match(/https?:\/\/[^\s<>)]*|#\d+/gi);
  if (refs?.length !== 1) return;
  const short = /^(?:PR|merged|landed) #([1-9]\d*)\b/i.exec(summary);
  if (short && projectRepo) return `https://github.com/${projectRepo}/pull/${short[1]}`;
  const prefix = summary.slice(0, summary.indexOf(refs[0]!)).trim();
  if (!/^(?:(?:merged|landed|handoff|opened)(?: PR)?|PR|pull request)?[: ]*<?$/i.test(prefix)) return;
  return refs[0]!.replace(/[.,;:]$/, "");
}

export async function ticketPrs(s: Store, id: string, projectId: string | null, scalar: unknown): Promise<Pr[]> {
  const { event, project, spinoff } = s.t;
  const history = await s.q.select().from(event)
    .where(and(eq(event.item_id, id), or(eq(event.source, "github"), and(eq(event.source, "ob"), eq(event.type, "transition")))))
    .orderBy(desc(event.ts), desc(event.id)) as EventRow[];
  const prs = new Map<string, Pr>();
  function add(url: unknown, raw: unknown, latest_type: string | null, ts: string | null, eventId?: number) {
    const link = typeof url === "string" ? pull.exec(url) : null;
    const text = typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
    const named = label.exec(text);
    if (!link && !named) return;
    const key = link ? `${link[1]}#${link[2]}` : `${named![1] ?? ""}#${named![2]}`;
    // A bare number without a URL cannot establish repository identity.
    const identity = !link && !named?.[1] ? `event:${eventId}` : key.toLowerCase();
    const prior = prs.get(identity);
    if (prior) {
      prior.url ??= link?.[0] ?? null;
      return;
    }
    const pr = named && (!link || text.toLowerCase() === key.toLowerCase()) ? text : key;
    prs.set(identity, { pr, url: link?.[0] ?? null, latest_type, ts });
  }

  const rows = history.map(e => ({ e, p: parsePayload(e) ?? {} }));
  const ids = rows.flatMap(({ e, p }) => e.source === "ob" && typeof p.note === "string" && /^(?:PR|merged|landed) #/i.test(p.note.trim()) &&
    Number.isSafeInteger(p.spinoff_row) ? [p.spinoff_row as number] : []);
  const repos = new Map<number, string>();
  if (projectId && ids.length) {
    const matches = await s.q.select({ id: spinoff.id, remote: project.git_remote }).from(spinoff)
      .innerJoin(project, eq(project.id, spinoff.repo))
      .where(and(eq(project.id, projectId), inArray(spinoff.id, ids))) as { id: number; remote: string | null }[];
    for (const m of matches) {
      const slug = remote.exec(m.remote?.replace(/\.git$/, "") ?? "")?.[1];
      if (slug) repos.set(m.id, slug);
    }
  }
  for (const { e, p } of rows) {
    if (e.source === "github") {
      add(p.url, p.pr, e.type, e.ts, e.id);
      continue;
    }
    const rowId = typeof p.spinoff_row === "number" && Number.isSafeInteger(p.spinoff_row) && p.spinoff_row > 0
      ? p.spinoff_row : null;
    if (!rowId && !p.event) continue;
    const kind = p.event ?? (p.to === "handed-off" ? "handoff" : p.to === "landed" ? "land" : null);
    if (kind !== "handoff" && kind !== "land") continue;
    const urls = kind === "handoff" ? p.pr_urls : p.pr_url;
    if (urls == null || (Array.isArray(urls) && !urls.length)) {
      if (rowId) add(summaryLink(p.note, repos.get(rowId)), null, kind, e.ts);
    } else if (kind === "handoff" && Array.isArray(urls)) {
      for (const url of urls) add(url, null, kind, e.ts);
    } else if (kind === "land") add(urls, null, kind, e.ts);
  }
  const savedLabel = typeof scalar === "string" && label.exec(scalar)?.[1] ? scalar : null;
  add(scalar, savedLabel, null, null);
  return [...prs.values()];
}
