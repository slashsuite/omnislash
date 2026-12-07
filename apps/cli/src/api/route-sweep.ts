// A read-only sweep of the API surface against one server: every GET route in OB_API_ROUTES is asked once,
// with a placeholder for each `:param`, and the answer says whether the server serves that route at all.
//
// The server answers a route it does not serve with 404 `unknown_endpoint` (server.ts) and every other refusal
// with another code (invalid_request, not_found, forbidden, timeout). A 401 or 403, from the server or from
// Cloudflare Access in front of it, is refused: the credentials were turned away, so it proves nothing about the
// route. Any other answer below 500 that is not `unknown_endpoint` proves the route is served: a 404 `not_found`
// for the placeholder id is the route working. A 5xx, a timeout or a body that is not JSON is a fault, reported
// apart from a gap.
//
// GET only, on purpose: a POST or DELETE probe against a live tracker writes. The two Google browser routes are
// skipped too, because they start an OAuth flow and burn its one-time state.

import { OB_API_PREFIX, OB_API_ROUTES, apiTimeoutFor, type ObApiRoute } from "./contract.ts";
import { normalizeBase, resolveAccessCredentials, resolveApiToken } from "./config.ts";
import { redactSecrets } from "./client.ts";

/** What every `:param` segment is replaced with: no real item, ref, file or job has this name. */
const SWEEP_PARAM = "sweep-probe";

/** GET routes the sweep never asks, each with its reason. */
const SKIPPED: Readonly<Record<string, string>> = {
  "/google/auth": "a browser OAuth entry point: it resumes a one-time state",
  "/google/callback": "a browser OAuth return: it burns the one-time state",
};

export interface SweepPlan {
  probes: { route: ObApiRoute; path: string }[];
  skipped: { route: ObApiRoute; reason: string }[];
}

/** Every GET route as a request path (under the prefix), with the routes it will not ask and why. */
export function planSweep(routes: readonly ObApiRoute[] = OB_API_ROUTES): SweepPlan {
  const plan: SweepPlan = { probes: [], skipped: [] };
  for (const route of routes) {
    if (route.method !== "GET") continue;
    const reason = SKIPPED[route.path];
    if (reason) {
      plan.skipped.push({ route, reason });
      continue;
    }
    const path = route.path
      .split("/")
      .map((s) => (s.startsWith(":") ? SWEEP_PARAM : s))
      .join("/");
    plan.probes.push({ route, path });
  }
  return plan;
}

export type SweepVerdict =
  | { kind: "served" }
  | { kind: "gap" }
  | { kind: "refused"; why: string }
  | { kind: "fault"; why: string };

/** One answer: served, a gap (the server does not serve the route), refused (a 401 or 403), or a fault (it broke answering). */
export function classify(status: number, body: string): SweepVerdict {
  // Before the parse: Cloudflare Access refuses with an HTML page.
  if (status === 401) return { kind: "refused", why: "401, the credentials were not accepted" };
  if (status === 403) return { kind: "refused", why: "403, the credentials do not allow this route" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { kind: "fault", why: `${status} with a body that is not JSON` };
  }
  const error = (parsed as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  const code = typeof error?.code === "string" ? error.code : undefined;
  if (status >= 500) {
    const message = typeof error?.message === "string" ? `: ${error.message}` : "";
    return { kind: "fault", why: `${status}${code ? ` ${code}` : ""}${message}` };
  }
  if (code === "unknown_endpoint") return { kind: "gap" };
  return { kind: "served" };
}

export interface SweepDeps {
  token: string;
  access?: { id: string; secret: string } | null | undefined;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Per-request deadline in ms. */
  timeoutMs?: number;
  /** How many requests are in flight at once. */
  concurrency?: number;
  out?: (line: string) => void;
}

export interface SweepResult {
  served: string[];
  gaps: string[];
  refused: { path: string; why: string }[];
  faults: { path: string; why: string }[];
  skipped: string[];
}

/** Ask every planned route on `base` and sort the answers. Prints nothing; see runSweep for the report. */
export async function sweep(base: string, deps: SweepDeps, plan: SweepPlan = planSweep()): Promise<SweepResult> {
  const doFetch = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const timeoutMs = deps.timeoutMs ?? 30_000;
  const secrets = [deps.token, deps.access?.secret ?? ""];
  const headers: Record<string, string> = { authorization: `Bearer ${deps.token}`, accept: "application/json" };
  if (deps.access) {
    headers["CF-Access-Client-Id"] = deps.access.id;
    headers["CF-Access-Client-Secret"] = deps.access.secret;
  }
  const result: SweepResult = { served: [], gaps: [], refused: [], faults: [], skipped: plan.skipped.map((s) => s.route.path) };
  const verdicts: SweepVerdict[] = Array.from({ length: plan.probes.length });
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      const probe = plan.probes[i];
      if (!probe) return;
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), apiTimeoutFor(probe.path, timeoutMs));
      try {
        const res = await doFetch(`${base}${OB_API_PREFIX}${probe.path}`, { method: "GET", headers, signal: abort.signal, redirect: "manual" });
        verdicts[i] = classify(res.status, await res.text());
      } catch (err) {
        const why = abort.signal.aborted ? `no answer in ${apiTimeoutFor(probe.path, timeoutMs)}ms` : redactSecrets(String((err as Error)?.message ?? err), secrets);
        verdicts[i] = { kind: "fault", why };
      } finally {
        clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, deps.concurrency ?? 4) }, worker));
  plan.probes.forEach((probe, i) => {
    const v = verdicts[i]!;
    if (v.kind === "served") result.served.push(probe.route.path);
    else if (v.kind === "gap") result.gaps.push(probe.route.path);
    else if (v.kind === "refused") result.refused.push({ path: probe.route.path, why: v.why });
    else result.faults.push({ path: probe.route.path, why: v.why });
  });
  return result;
}

const USAGE = "usage: bun scripts/route-sweep.ts <base-url>   for example https://api.example.org:5050";

/**
 * The command: `argv` is the arguments after the script. Exit 0 when every route is served, 1 on any gap,
 * refusal or fault, 2 on a usage error (no url, a bad url, or no API token). The token is read the way `ob` reads it and
 * is never printed.
 */
export async function runSweep(argv: readonly string[], deps: Partial<SweepDeps> = {}): Promise<number> {
  const out = deps.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err = (line: string) => process.stderr.write(`${line}\n`);
  const raw = argv[0]?.trim();
  if (!raw || argv.length !== 1) {
    err(USAGE);
    return 2;
  }
  let base: string;
  let token: string;
  try {
    base = normalizeBase(raw, "the base url");
    token = deps.token ?? resolveApiToken();
  } catch (e) {
    err((e as Error).message);
    err(USAGE);
    return 2;
  }
  const access = deps.access === undefined ? resolveAccessCredentials() : deps.access;
  const result = await sweep(base, { ...deps, token, access });
  for (const path of result.gaps) out(`gap    GET ${OB_API_PREFIX}${path}  not served (unknown_endpoint)`);
  for (const r of result.refused) out(`refused GET ${OB_API_PREFIX}${r.path}  ${r.why}`);
  for (const f of result.faults) out(`fault  GET ${OB_API_PREFIX}${f.path}  ${f.why}`);
  out(
    `${base}: ${result.served.length} served, ${result.gaps.length} gaps, ${result.refused.length} refused, ${result.faults.length} faults, ${result.skipped.length} skipped (${result.skipped.join(", ")})`,
  );
  return result.gaps.length + result.refused.length + result.faults.length === 0 ? 0 : 1;
}
