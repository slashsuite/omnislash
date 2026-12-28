import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import type { SectionEdit, Chain } from "../../../../platform/dashboard-kit/src/server/model-sections.ts";
import { ModelsFileError, loadModelsFile, modelsFilePath, type ModelsFile } from "../../../cli/src/models-file.ts";
import { configIo } from "../../../../platform/dashboard-kit/src/server/config-io.ts";
import {
  editModels,
  loadModelsView,
  type ModelsEditResult,
  type ModelsView,
} from "../../../../platform/dashboard-kit/src/server/model-routes.ts";
import { loadFavorites, type T3Favorites } from "../../../cli/src/t3-favorites.ts";
import { providedStore } from "../../provided-store.ts";

// OS-146: the Models page's server functions over OS-145's `model_routes` setting. The store comes from serve.ts
// (providedStore), never opened here. Every check of a value is model-routes.ts's, inside the kit's editModels; the
// validators below only check the request's shape. This host's models file is read to show what it overrides and
// is never written.

export type { ModelsView, SectionEdit, Chain, ModelsEditResult };

export interface ModelsPage {
  view: ModelsView;
  /** Why this host's models file was not read (it does not parse). */
  notes: string[];
  /** OS-240: the T3 favourite models `ob models sync-favorites` last stored, the model dropdowns' options; null when never synced. */
  favourites: T3Favorites | null;
}

/** This host's models file, or null with the reason it could not be read (shown, not thrown). */
function hostFile(notes: string[]): ModelsFile | null {
  try {
    return loadModelsFile();
  } catch (e) {
    if (!(e instanceof ModelsFileError)) throw e;
    notes.push(`${e.message}; showing the server's routes without it`);
    return null;
  }
}

export const getModels = createServerFn({ method: "GET" }).handler(async (): Promise<ModelsPage> => {
  const notes: string[] = [];
  const file = hostFile(notes);
  const io = configIo(await providedStore());
  return { view: await loadModelsView(io, file, { filePath: modelsFilePath() }), notes, favourites: await loadFavorites(io) };
});

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string") throw new Error(`${name} must be a string`);
  return v;
};

const num = (v: unknown, name: string): number => {
  if (typeof v !== "number") throw new Error(`${name} must be a number`);
  return v;
};

const list = (v: unknown, name: string): Array<Record<string, unknown>> => {
  if (!Array.isArray(v)) throw new Error(`${name} must be a list`);
  return v.map((e) => (e ?? {}) as Record<string, unknown>);
};

// The kit checks each chain and the complete reader graph with the CLI validators.
function shapeOf(d: unknown): SectionEdit {
  const o = (d ?? {}) as Record<string, unknown>;
  const active = o.active === null ? null : str(o.active, "active");
  const section = o.section;
  if (section === "builders")
    return {
      active,
      section,
      ranges:
        o.ranges === null
          ? null
          : list(o.ranges, "ranges").map((r) => ({
              from: num(r.from, "from"),
              to: num(r.to, "to"),
              value: r.value as Chain,
            })),
    };
  if (section === "reviews") return { active, section, review: o.review as ModelsView["review"] };
  if (section === "roles" || section === "ticket" || section === "jobs")
    return {
      active,
      section,
      changes: list(o.changes, "changes").map((r) => ({
        route: str(r.route, "route"),
        value: r.value as Chain | null,
      })),
    };
  throw new Error("Unknown model section");
}

/** One edit of the server's model_routes. Refused over cleartext off this machine (the kit's write gate). */
export const saveModels = createServerFn({ method: "POST" })
  .validator(shapeOf)
  .handler(async ({ data }): Promise<ModelsEditResult> => {
    const file = hostFile([]);
    return await editModels({ request: getRequest(), store: providedStore }, data, file, modelsFilePath());
  });
