import { useState } from "react";
import { getReleaseActivity } from "../../server/jasper/release-activity.ts";

type Data = Awaited<ReturnType<typeof getReleaseActivity>>;

export function ReleaseActivity({ data, initiative, release }: { data: Data; initiative: string; release: string }) {
  const [page, setPage] = useState(data);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  if (page.kind !== "ok") return <p>Release unavailable.</p>;
  const { rows, cursor } = page;
  async function earlier() {
    if (!cursor || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const next = await getReleaseActivity({ data: { initiative, release, older: cursor } });
      setPage(next.kind === "ok" ? { ...next, rows: [...rows, ...next.rows] } : next);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return <section className="space-y-3 rounded-lg border border-current/20 p-4">
    <h2 className="text-xl font-semibold">Activity</h2>
    <p className="text-sm">History covers only audit records linked to this release.</p>
    {rows.length ? <ol className="divide-y divide-current/20">
      {rows.map(({ label, actor, ts }, index) => <li key={index} className="space-y-1 py-3">
        <strong>{label}</strong>
        <div className="flex flex-wrap gap-x-3 text-sm">
          <span>{actor}</span>
          <time dateTime={ts}>{new Date(ts).toISOString().slice(0, 19).replace("T", " ")} UTC</time>
        </div>
      </li>)}
    </ol> : <p>{cursor ? "No matching activity in this group." : "No recorded activity for this release."}</p>}
    {failed && <p role="alert">Could not load earlier activity. Try again.</p>}
    <div className="flex flex-wrap items-center gap-3">
      {cursor && <button type="button" disabled={loading} onClick={earlier}
        className="rounded-lg border border-current/30 px-4 py-2 hover:bg-current/5">Earlier activity</button>}
      <a className="underline underline-offset-4" href={`/projects/releases/${initiative}/${release}`}>Back to Overview</a>
    </div>
  </section>;
}
