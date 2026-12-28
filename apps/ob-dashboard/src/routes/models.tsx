import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Button, PageHeader } from "@slashsuite/ui-react";
import { ModelChain, ModelSelect } from "../components/ModelChain.tsx";
import { ModelRanges, ModelRow } from "../components/ModelRanges.tsx";
import { teamSearch } from "../components/GroupPicker.tsx";
import { checkedAtText } from "../lib/time.ts";
import { draftsOf, rangesOf, type DraftRange } from "../lib/ranges.ts";
import { getModels, saveModels, type SectionEdit, type Chain, type ModelsView } from "../server/models.ts";

export const Route = createFileRoute("/models")({ validateSearch: teamSearch, loader: () => getModels(), component: Models });

const tabs = {
  builders: "Builders",
  roles: "Team roles",
  ticket: "Ticket review",
  reviews: "Code reviews",
  jobs: "Background jobs",
};
type Section = keyof typeof tabs;
const sections = Object.keys(tabs) as Section[];
const headings = {
  builders: "Build by complexity",
  roles: "Choose each role’s model",
  ticket: "Check the plan before building",
  reviews: "Review code by complexity",
  jobs: "Run sweeps, subagents and scheduled jobs",
};
const purposes: Record<string, [string, string]> = {
  "role.architect": ["Architect", "Plan and coordinate work"],
  "role.sentinel": ["Sentinel", "Monitor work in progress"],
  "role.muse": ["Muse", "Explore ideas"],
  reviewer: ["Reviewer", "Check ticket plans"],
  "sweep.first": ["Initial sweep", "Scan for issues"],
  "sweep.escalate": ["Escalated sweep", "Investigate flagged issues"],
  "subagent.explore": ["Explore", "Research a question"],
  "subagent.fixup": ["Fix up", "Apply follow-up fixes"],
};
type Named = "roles" | "jobs" | "ticket";
type Changes = Record<string, Chain | null>;
type Readers = ModelsView["review"]["readers"];
type ReviewDraft = { readers: Readers; rows: DraftRange<string[]>[] };
type Drafts = { builders: DraftRange<Chain>[] | null; reviews: ReviewDraft } & Record<Named, Changes>;
function initial(view: ModelsView): Drafts {
  return {
    builders: draftsOf(view.bands, (b) => b.value),
    reviews: { readers: view.review.readers, rows: draftsOf(view.review.tiers, (t) => t.legs) },
    roles: {},
    ticket: {},
    jobs: {},
  };
}
function payload(section: Section, active: string | null, drafts: Drafts): SectionEdit {
  if (section === "builders") {
    const ranges = drafts.builders && rangesOf(drafts.builders);
    if (typeof ranges === "string") throw new Error(ranges);
    return { section, active, ranges };
  }
  if (section === "reviews") {
    const ranges = rangesOf(drafts.reviews.rows);
    if (typeof ranges === "string") throw new Error(ranges);
    return {
      section,
      active,
      review: { readers: drafts.reviews.readers, tiers: ranges.map(({ from, to, value }) => ({ from, to, legs: value })) },
    };
  }
  return { section, active, changes: Object.entries(drafts[section]).map(([route, value]) => ({ route, value })) };
}
function summary(value: Chain) {
  return value.chain.map((m, i) => `${m} · ${value.efforts[i] ?? "Default"}`).join(" → ");
}
function sectionFor(route: string): Named {
  return route === "reviewer" ? "ticket" : route.startsWith("role.") ? "roles" : "jobs";
}
function readerSummary(readers: Readers, legs: string[]) {
  return legs
    .map((leg) => {
      const r = readers[leg];
      return r ? `${leg} · ${r.model}${r.fallback ? " → " + r.fallback : ""}` : `${leg} (missing reader)`;
    })
    .join(" • ");
}
function Reviews({
  view,
  draft,
  change,
  favourites,
}: {
  view: ModelsView;
  draft: ReviewDraft;
  change: (d: ReviewDraft) => void;
  favourites: string[];
}) {
  const { readers, rows } = draft;
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const put = (leg: string, spec: Readers[string]) => change({ ...draft, readers: { ...readers, [leg]: spec } });
  const local = view.localReview;
  return (
    <>
      <ModelRanges
        name="review"
        rows={rows}
        change={(rows) => change({ ...draft, rows })}
        summary={(legs) => readerSummary(readers, legs)}
        local={(row) =>
          local &&
          local.tiers
            .filter(
              (t) =>
                t.from <= Number(row.to) &&
                t.to >= Number(row.from) &&
                (view.hostSelection || t.legs.some((l) => view.localReaders.includes(l))),
            )
            .map((t) => `${t.from}–${t.to} · ${readerSummary(local.readers, t.legs)}`)
            .join("; ")
        }
        edit={(legs, put, label) => (
          <div className="model-tools">
            {Object.keys(readers).map((leg) => (
              <label key={leg}>
                <input
                  type="checkbox"
                  aria-label={`${leg} on ${label}`}
                  checked={legs.includes(leg)}
                  onChange={(e) => put(e.target.checked ? [...legs, leg] : legs.filter((l) => l !== leg))}
                />{" "}
                {leg}
              </label>
            ))}
          </div>
        )}
      />
      <h3>Named readers</h3>
      {Object.entries(readers).map(([leg, r]) => {
        const effective = local?.readers[leg];
        const used =
          rows.some((row) => row.value.includes(leg)) || Object.values(readers).some((other) => other.fallback === leg);
        return (
          <ModelRow
            key={leg}
            name={leg}
            title={leg}
            purpose="Code reader"
            summary={r.model + (r.fallback ? " → " + r.fallback : "")}
            local={
              view.hostSelection && !effective
                ? "Reader unavailable"
                : effective && view.localReaders.includes(leg) && effective.model
            }
          >
            <ModelSelect
              label={`Model for reader ${leg}`}
              favourites={favourites}
              value={r.model}
              onChange={(model) => put(leg, { ...r, model })}
            />
            <div className="model-tools">
              <label>
                Fallback{" "}
                <select
                  aria-label={`Fallback for ${leg}`}
                  value={r.fallback ?? ""}
                  onChange={(e) => put(leg, e.target.value ? { model: r.model, fallback: e.target.value } : { model: r.model })}
                >
                  <option value="">None</option>
                  {Object.keys(readers)
                    .filter((l) => l !== leg)
                    .map((l) => (
                      <option key={l}>{l}</option>
                    ))}
                </select>
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={used}
                onClick={() =>
                  change({ ...draft, readers: Object.fromEntries(Object.entries(readers).filter(([l]) => leg !== l)) })
                }
              >
                Remove reader
              </Button>
              {used && <small>Remove this reader from ranges and fallbacks first.</small>}
            </div>
          </ModelRow>
        );
      })}
      <div className="model-tools">
        <input aria-label="New reader name" placeholder="Reader name" value={name} onChange={(e) => setName(e.target.value)} />
        <ModelSelect label="New reader model" value={model} favourites={favourites} onChange={setModel} />
        <Button
          size="sm"
          variant="outline"
          disabled={!name.trim() || !model || Object.hasOwn(readers, name.trim())}
          onClick={() => {
            put(name.trim(), { model });
            setName("");
            setModel("");
          }}
        >
          Add reader
        </Button>
      </div>
    </>
  );
}

function Models() {
  const page = Route.useLoaderData();
  const [view, setView] = useState(page.view);
  const [loaded, setLoaded] = useState(page.view);
  const [section, select] = useState<Section>("builders");
  const [changes, setChanges] = useState<Partial<Drafts>>({});
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const base = initial(view);
  const drafts = { ...base, ...changes };
  const favourites = page.favourites?.models ?? [];
  const dirty = (key: Section) => JSON.stringify(drafts[key]) !== JSON.stringify(base[key]);
  // A new loader result can refresh a clean editor. Keep dirty drafts bound
  // to their original active selection so they cannot land on another one.
  if (loaded !== page.view && !busy && !sections.some(dirty)) {
    setLoaded(page.view);
    setView(page.view);
    setChanges({});
  }
  function change(patch: Partial<Drafts>) {
    setMessage("");
    setChanges({ ...changes, ...patch });
  }
  function reset() {
    setRevision((n) => n + 1);
    const next = { ...changes };
    delete next[section];
    setChanges(next);
    setMessage("");
  }
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const result = await saveModels({ data: payload(section, view.active, drafts) });
      if (!result.ok) {
        setMessage(result.error);
        return;
      }
      setLoaded(page.view);
      setView(result.view);
      const next = { ...changes };
      delete next[section];
      setChanges(next);
      setMessage("Saved");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const chain = (value: Chain, put: (v: Chain) => void, name: string) => (
    <ModelChain
      name={name}
      {...value}
      levels={view.efforts}
      favourites={favourites}
      onChange={(chain, efforts) => put({ chain, efforts })}
    />
  );
  function switchTo(key: Section) {
    select(key);
    setMessage("");
  }
  return (
    <div className="models">
      <PageHeader title="Models" description="Choose the models and reasoning effort used by the server." />
      {page.notes.map((note) => (
        <p className="text-amber-700" key={note}>
          {note}
        </p>
      ))}
      {view.hostSelection && (
        <p className="text-amber-700">This dashboard host overrides the active server selection. Local values are read-only.</p>
      )}
      {view.file.present && <small>Local overrides apply only on this dashboard host · {view.file.path}</small>}
      <small>
        {favourites.length
          ? `${favourites.length} T3 favourites · synced ${checkedAtText(page.favourites!.synced_at)}`
          : "No T3 favourite models synced yet"}
        . Update with <code>ob models sync-favorites</code> on the T3 machine.
      </small>
      <div role="tablist" aria-label="Model settings">
        {sections.map((key, i) => (
          <button
            role="tab"
            key={key}
            id={key}
            aria-selected={key === section}
            aria-controls="model-panel"
            tabIndex={section === key ? 0 : -1}
            disabled={busy}
            onClick={() => switchTo(key)}
            onKeyDown={(e) => {
              const target = (
                { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: sections.length - 1 } as Record<string, number>
              )[e.key];
              if (target === undefined) return;
              e.preventDefault();
              const next = sections[(target + sections.length) % sections.length]!;
              switchTo(next);
              document.getElementById(next)?.focus();
            }}
          >
            {tabs[key]}
            {dirty(key) && (
              <span className="text-amber-700" aria-label="Unsaved changes">
                {" "}
                ●
              </span>
            )}
          </button>
        ))}
      </div>
      <fieldset id="model-panel" role="tabpanel" aria-labelledby={section} disabled={busy} key={section + revision}>
        <h2>{headings[section]}</h2>
        {section === "builders" ? (
          <>
            <small>Cover scores 1–10 without gaps or overlaps. Fallbacks run in order.</small>
            {drafts.builders ? (
              <ModelRanges
                rows={drafts.builders}
                name="builder"
                change={(builders) => change({ builders })}
                summary={summary}
                edit={chain}
                local={(row) =>
                  view.local
                    .filter((b) => b.from <= Number(row.to) && b.to >= Number(row.from))
                    .map((b) => `${b.from}–${b.to} · ${summary(b.value)}`)
                    .join("; ")
                }
              />
            ) : (
              <p>Saving will restore the default ranges.</p>
            )}
            {drafts.builders && view.bands.some((b) => b.source === "server") && (
              <Button size="sm" variant="outline" onClick={() => change({ builders: null })}>
                Unset builder ranges
              </Button>
            )}
          </>
        ) : section === "reviews" ? (
          <Reviews draft={drafts.reviews} view={view} change={(reviews) => change({ reviews })} favourites={favourites} />
        ) : (
          view.routes
            .filter((r) => sectionFor(r.route) === section)
            .map((r) => {
              const key = r.route;
              const patch = drafts[section];
              const own = Object.hasOwn(patch, key) ? patch[key] : r.explicit ? r.value : null;
              const value = own ?? r.inherited;
              const [title, purpose] = purposes[key] ?? [key.slice(4), "Scheduled job"];
              function put(next: Chain | null) {
                const updated = { ...patch, [key]: next };
                if (JSON.stringify(next) === JSON.stringify(r.explicit ? r.value : null)) delete updated[key];
                change({ [section]: updated });
              }
              return (
                <ModelRow
                  key={key}
                  name={key}
                  title={title!}
                  purpose={purpose!}
                  summary={
                    r.editable && (
                      <>
                        {summary(value)}
                        <small>{own ? "Server" : "Inherited from " + r.label}</small>
                      </>
                    )
                  }
                  local={r.local && summary(r.local)}
                >
                  {r.editable && (
                    <>
                      {chain(value, put, key)}
                      {own ? (
                        <Button size="sm" variant="outline" onClick={() => put(null)}>
                          Unset route
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" onClick={() => put(value)}>
                          Set explicitly
                        </Button>
                      )}
                    </>
                  )}
                </ModelRow>
              );
            })
        )}
        <footer>
          <span>{dirty(section) ? "Unsaved changes" : "No unsaved changes"}</span>
          <Button size="sm" variant="outline" disabled={!dirty(section)} onClick={reset}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" disabled={!dirty(section)} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </footer>
        {message && (
          <p
            className={message === "Saved" ? "text-emerald-700" : "text-amber-700"}
            role={message === "Saved" ? "status" : "alert"}
          >
            {message}
          </p>
        )}
      </fieldset>
    </div>
  );
}
