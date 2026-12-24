import { checkRouteSpec, rangeRoute, type RouteSpec } from "../../../../apps/cli/src/models-file.ts";
import {
  ModelRoutesError,
  parseChain,
  routeNames,
  setReaderRanges,
  serverReview,
  withBuilderRanges,
  withoutRoute,
  withProfileReview,
  withRoute,
  writeProfile,
  type RouteInputs,
} from "../../../../apps/cli/src/model-routes.ts";
import { checkReaderChanges, type ReviewReaders } from "../../../../apps/cli/src/review-readers.ts";

export type Chain = { chain: string[]; efforts: (string | null)[] };
export type SectionEdit = { active: string | null } & (
  | { section: "builders"; ranges: Array<{ from: number; to: number; value: Chain }> | null }
  | { section: "reviews"; review: ReviewReaders }
  | { section: "roles" | "ticket" | "jobs"; changes: Array<{ route: string; value: Chain | null }> }
);

function checked(name: string, value: Chain): RouteSpec {
  const spec = checkRouteSpec(name, value);
  if (!spec.efforts) throw new ModelRoutesError("Choose an effort or Default for each model");
  for (const id of spec.chain) {
    if (id.includes(",")) throw new ModelRoutesError("Each entry must contain one model");
    parseChain(id);
  }
  return spec;
}

// The CLI's edit helpers validate providers and coverage. Install the aligned specs
// afterwards because those helpers accept only a shared effort.
export function applySection(inputs: RouteInputs, edit: SectionEdit) {
  const server = { ...inputs, file: null };
  const profile = writeProfile(server);
  if (edit.active !== server.server.active)
    throw new ModelRoutesError("The active server configuration changed. Reload before saving.");
  let next = server.server;
  if (edit.section === "reviews") {
    if (!Array.isArray(edit.review?.tiers)) throw new ModelRoutesError("Supply the review ranges");
    const review = setReaderRanges(edit.review, edit.review.tiers);
    const dropped = Object.keys(edit.review.readers).find((leg) => !Object.hasOwn(review.readers, leg));
    if (dropped) throw new ModelRoutesError(`Unsupported reader or model for ${dropped}`);
    checkReaderChanges(serverReview(server, profile).value, review);
    return withProfileReview(next, profile, review);
  }
  if (edit.section === "builders") {
    if (edit.ranges === null) return withoutRoute(next, profile, "builder");
    const ranges = edit.ranges.map(({ from, to, value }) => ({ from, to, spec: checked(rangeRoute({ from, to }), value) }));
    next = withBuilderRanges(
      next,
      profile,
      ranges.map(({ from, to, spec }) => ({ from, to, chain: spec.chain })),
    );
    for (const range of ranges) next.profiles[profile]!.routes[rangeRoute(range)] = range.spec;
    return next;
  }
  const allowed = new Set(
    routeNames(server).filter((name) => {
      if (edit.section === "ticket") return name === "reviewer";
      if (edit.section === "roles") return name.startsWith("role.");
      return edit.section === "jobs" && /^(job|sweep|subagent)\./.test(name);
    }),
  );
  if (!edit.changes.length) throw new ModelRoutesError("No changes to save");
  for (const { route, value } of edit.changes) {
    if (!allowed.delete(route)) throw new ModelRoutesError(`Unexpected or repeated route: ${route}`);
    if (value === null) next = withoutRoute(next, profile, route);
    else {
      const spec = checked(route, value);
      next = withRoute(next, profile, route, spec.chain);
      next.profiles[profile]!.routes[route] = spec;
    }
  }
  return next;
}
