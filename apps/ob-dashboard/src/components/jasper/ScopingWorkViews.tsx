import { useState } from "react";
import type { ScopingView } from "../../server/jasper/scoping-facts.ts";

type Work = ScopingView["risks"][number];
const control = "min-w-0 rounded-md border border-neutral-300 bg-white px-3 py-2 text-base dark:border-neutral-700 dark:bg-neutral-900";

function byDate(a: Work, b: Work) {
  return Number(!a.due) - Number(!b.due) || (a.due ?? "").localeCompare(b.due ?? "") || a.key.localeCompare(b.key, undefined, { numeric: true });
}

function byPriority(a: Work, b: Work) {
  return Number(b.open) - Number(a.open) || Number(b.blocking) - Number(a.blocking) || byDate(a, b);
}

function Rows({ items, timeline }: { items: Work[]; timeline: boolean }) {
  return <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 text-sm dark:divide-neutral-800 dark:border-neutral-800">
    {items.map(item => <li key={item.key} className="grid items-center gap-x-3 gap-y-1 px-3 py-2 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1fr)_10rem_8rem_7rem]">
      <div className="flex items-baseline gap-3">
        <span className="font-mono text-neutral-600 dark:text-neutral-400">{item.key}</span>
        <span className="min-w-0 flex-1 text-base font-medium">{item.title}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={item.open ? "text-sky-700 dark:text-sky-300" : "text-neutral-500 dark:text-neutral-400"}>{item.open ? "Open" : "Closed"}</span>
        {item.blocking && <span className="rounded bg-amber-500/15 px-2 text-amber-800 dark:text-amber-300">Blocking</span>}
      </div>
      <span>{item.owner ?? "Unassigned"}</span>
      {!timeline && <span className="tabular-nums lg:text-right">{item.due ?? "Undated"}</span>}
    </li>)}
  </ul>;
}

export function ScopingWork({ view }: { view: ScopingView }) {
  const [mode, setMode] = useState("Tasks");
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("");
  const [status, setStatus] = useState("");
  const timeline = mode === "Timeline";
  const all = [...view.questions, ...view.risks];
  const owners = [...new Set(all.flatMap(item => item.owner ? [item.owner] : []))].sort();
  const query = search.trim().toLowerCase();
  const items = all.filter(item =>
    (!owner || owner === (item.owner ? "owner:" + item.owner : "unassigned")) &&
    (!status || item.open === (status === "open")) &&
    [item.key, item.title, item.owner].some(value => value?.toLowerCase().includes(query))
  ).sort(timeline ? byDate : byPriority);

  const groups = new Map<string, Work[]>();
  if (timeline) {
    for (const item of items) {
      const date = item.due ?? "Undated";
      const group = groups.get(date);
      if (group) group.push(item);
      else groups.set(date, [item]);
    }
  }

  return <section aria-label="Release work" className="space-y-3 border-t border-neutral-200 pt-6 dark:border-neutral-800">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Release work</h2>
      <div className="flex rounded-lg border border-neutral-300 p-1 dark:border-neutral-700">
        {["Tasks", "Timeline"].map(name => <button key={name} type="button" aria-current={mode === name}
          className="rounded-md px-3 py-1 text-base aria-[current=true]:bg-neutral-900 aria-[current=true]:text-white dark:aria-[current=true]:bg-neutral-100 dark:aria-[current=true]:text-neutral-900"
          onClick={() => setMode(name)}>{name}</button>)}
      </div>
    </div>
    {!all.length ? <p>No questions or risks for this release.</p> : <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr]">
        <input className={control + " col-span-2 sm:col-span-1"} type="search" aria-label="Search work"
          placeholder="Search key, title or owner" value={search} onChange={e => setSearch(e.target.value)} />
        <select className={control} aria-label="Work owner" value={owner} onChange={e => setOwner(e.target.value)}>
          <option value="">All owners</option>
          <option value="unassigned">Unassigned</option>
          {owners.map(name => <option key={name} value={"owner:" + name}>{name}</option>)}
        </select>
        <select className={control} aria-label="Work status" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
        </select>
      </div>
      <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">{items.length} of {all.length} items · {items.filter(item => item.open).length} open</p>
      {!items.length ? <p>No matching work.</p> : timeline ?
        Array.from(groups, ([date, group]) =>
          <div key={date} className="space-y-2">
            <h3 className="text-base font-semibold">{date}</h3>
            <Rows items={group} timeline />
          </div>) : <Rows items={items} timeline={false} />}
    </>}
  </section>;
}
