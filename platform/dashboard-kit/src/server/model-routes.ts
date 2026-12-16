import { originFromRequest, writeGate } from "../../../../apps/cli/src/credentials.ts";
import {
  ModelsFileError,
  canonicalLeg,
  EFFORT_LEVELS,
  type ModelsFile,
  type RouteSpec,
} from "../../../../apps/cli/src/models-file.ts";
import {
  ModelRoutesError,
  activeProfileOf,
  builderBandsIn,
  loadServerRoutes,
  resolveRouteIn,
  resolveReview,
  routeNames,
  saveModelRoutes,
  serverReview,
  sourceLabel,
  withoutRoute,
  withProvider,
  type RouteInputs,
  type RouteSource,
} from "../../../../apps/cli/src/model-routes.ts";
import { ReviewReadersError, type ConfigIO } from "../../../../apps/cli/src/review-readers.ts";
import { applySection, type SectionEdit, type Chain } from "./model-sections.ts";
import { configIo } from "./config-io.ts";
import { assertSameOrigin } from "./same-origin.ts";
import type { WriteContext } from "./writes.ts";

export type ModelsView = ReturnType<typeof viewOf>;
export type ModelsEditResult = { ok: true; view: ModelsView } | { ok: false; error: string };

async function loadInputs(io: ConfigIO, file: ModelsFile | null): Promise<RouteInputs> {
  const sr = await loadServerRoutes(io);
  return { file, server: sr.server, legacyReaders: sr.legacyReaders, tierModels: sr.tierModels };
}

function chainOf(spec: RouteSpec): Chain {
  return { chain: spec.chain, efforts: spec.efforts ?? spec.chain.map(() => spec.effort ?? null) };
}

function viewOf(inputs: RouteInputs, file: { path: string; present: boolean }) {
  const server = { ...inputs, file: null };
  const active = inputs.server.active;
  const host = activeProfileOf(inputs).name;
  const switched = host !== active;
  const names = routeNames(server);
  const routes = [...new Set([...names, ...routeNames(inputs)])]
    .filter((name) => !name.startsWith("builder."))
    .map((route) => {
      const resolved = resolveRouteIn(server, route, active);
      const effective = resolveRouteIn(inputs, route, host);
      const explicit = active !== null && !!inputs.server.profiles[active]?.routes[route];
      const inherited = explicit
        ? resolveRouteIn({ ...server, server: withoutRoute(server.server, active, route) }, route, active)
        : resolved;
      return {
        route,
        explicit,
        editable: names.includes(route),
        value: chainOf(resolved),
        inherited: chainOf(inherited),
        label: sourceLabel(inherited),
        local: effective.source === "local" || switched ? chainOf(effective) : null,
      };
    });
  const bands: Array<{ from: number; to: number; value: Chain; source: RouteSource }> = builderBandsIn(server, active).map(
    (b) => {
      const value = chainOf(b);
      if (b.source === "default") value.chain = value.chain.map((m) => (m.startsWith("claude-") ? withProvider(m) : m));
      return { from: b.from, to: b.to, value, source: b.source };
    },
  );
  const local = builderBandsIn(inputs, host)
    .filter((b) => switched || b.source === "local")
    .map((b) => ({ from: b.from, to: b.to, value: chainOf(b) }));
  const review = serverReview(server, active).value;
  const effective = resolveReview(inputs, host).value;
  const overrides = Object.keys(inputs.file?.profiles[host ?? ""]?.review ?? {}).map(canonicalLeg);
  const localReaders = switched
    ? Object.keys(effective.readers)
    : overrides.filter((leg) => Object.hasOwn(effective.readers, leg));
  const localReview = switched || localReaders.length ? effective : null;
  return {
    file,
    active,
    hostSelection: switched,
    localReaders,
    routes,
    bands,
    local,
    review,
    localReview,
    efforts: [...EFFORT_LEVELS],
  };
}

export async function loadModelsView(io: ConfigIO, file: ModelsFile | null, opts: { filePath: string }): Promise<ModelsView> {
  return viewOf(await loadInputs(io, file), { path: file?.path ?? opts.filePath, present: file !== null });
}

/** The model-routes write's refusal over cleartext, beside the credential one (the same gate). */
function routesRefusal(origin: { proto: string; hostname: string }): string {
  return `refusing to change model routes over ${origin.proto}//${origin.hostname}: a model_routes write changes every machine, so it is taken only over https or on the machine itself. Reach the dashboard over https, or run \`ob models\` there`;
}

/**
 * One edit of the server's `model_routes`: the same-origin guard, then the TLS-or-loopback gate, then the store,
 * then model-routes.ts's pure edit and its validated save. A refusal (the gate, or a value model-routes.ts rejects)
 * comes back as `{ok: false, error}` with nothing stored; a cross-site request throws before the store is opened.
 */
export async function editModels(
  ctx: WriteContext,
  op: SectionEdit,
  file: ModelsFile | null,
  filePath: string,
): Promise<ModelsEditResult> {
  assertSameOrigin(ctx.request);
  const gate = writeGate(originFromRequest(ctx.request), routesRefusal);
  if (!gate.allowed) return { ok: false, error: gate.reason };
  const io = configIo(await ctx.store());
  try {
    const inputs = await loadInputs(io, file);
    const next = await saveModelRoutes(io, applySection(inputs, op));
    return { ok: true, view: viewOf({ ...inputs, server: next }, { path: file?.path ?? filePath, present: file !== null }) };
  } catch (e) {
    if (e instanceof ModelsFileError || e instanceof ModelRoutesError || e instanceof ReviewReadersError)
      return { ok: false, error: e.message };
    throw e;
  }
}
