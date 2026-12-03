/**
 * A stored time as `2026-11-24 08:30 UTC`. UTC and fixed, so the server's render and the browser's hydrate
 * agree whatever either's time zone; an unreadable stamp is shown as it was stored.
 */
export function checkedAtText(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
