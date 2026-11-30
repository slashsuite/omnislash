// The /alerts page's pill tone per alert rule, here so it is tested without rendering the route (OS-315).

/** Pill tone per rule: the most urgent rules warmer. */
export function toneOf(rule: number): "danger" | "warn" | "positive" | "neutral" {
  if (rule === 1 || rule === 4) return "danger"; // PR unreviewed / blocked
  // 218: a daemon job that keeps failing, or one installed nowhere, is dead ingestion, the loudest
  // thing on this page, since the whole class went unnoticed for weeks four times over.
  // 219: a credential the provider has REJECTED is the same outage one layer down, so it reads as loud
  // as a dead job. The Tokens page is where it gets fixed.
  if (rule === 7 || rule === 9 || rule === 11) return "danger"; // job failing / job never ran / credential invalid
  if (rule === 13) return "danger"; // OS-312: a scheduled job failing run after run
  if (rule === 2 || rule === 3 || rule === 6 || rule === 8) return "warn"; // aging / stale branch / overdue contact / job stale
  return "neutral"; // scope change
}
