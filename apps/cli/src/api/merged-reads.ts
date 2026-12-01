// The cross-project reads (`next`, `status`, `inflight`) with a home and a team server: both are asked at once and
// the answers are shown together, each row named by its server, home's first. A server that fails is named on stderr
// and the command exits 1 with the other's rows; nothing falls back from one server to the other.
import { AppError } from "../errors.ts";
import { print, renderLabelledItems, type LabelledItem } from "../output.ts";
import { criticalOnlyNext } from "../usage-gate.ts";
import { triageBanner } from "../commands/triage.ts";
import { attachT3Threads, renderStatusReport, statusJson, type StatusReport } from "../commands/status.ts";
import { apiT3RowSource } from "../t3/read.ts";
import { nightLine, nightLockForLine, type NightLock } from "../night.ts";
import { composeInflight, emitMergedInflight } from "../../../../platform/cli-coord/src/inflight.ts";
import { ApiError, type ApiClient } from "./client.ts";
import type { ServerLabel, Servers } from "./servers.ts";
import type { ApiCtx } from "./client-handlers.ts";

/** The per-call deadline of a merged read, so one server that never answers cannot hold the other's rows. */
const MERGED_TIMEOUT_MS = 20_000;
/** The short-outage retry of a merged read, in all. */
const MERGED_RETRY_MS = 5_000;

/**
 * The client limits of a merged read: a 20s deadline and 5s of retry, each left to the client (and so to its env
 * variable) when `OB_API_TIMEOUT_MS` or `OB_API_RETRY_MS` is set.
 */
export function mergedClientLimits(env: Record<string, string | undefined> = process.env): { timeoutMs?: number; retry?: { totalMs: number } } {
	return {
		...(env.OB_API_TIMEOUT_MS === undefined ? { timeoutMs: MERGED_TIMEOUT_MS } : {}),
		...(env.OB_API_RETRY_MS === undefined ? { retry: { totalMs: MERGED_RETRY_MS } } : {}),
	};
}

interface BothRead<T> {
	/** The servers that answered, home first. */
	ok: Array<{ label: ServerLabel; value: T }>;
	/** The servers whose read failed with an ApiError, home first. */
	failed: Array<{ label: ServerLabel; error: ApiError }>;
}

/**
 * Run `read` against home and team at once and wait for both. An ApiError is that server failing; any other
 * rejection is a bug and is rethrown once both have settled. Both failing throws one error naming both.
 */
export async function readBoth<T>(servers: Servers, read: (client: ApiClient) => Promise<T>): Promise<BothRead<T>> {
	const labels: ServerLabel[] = ["home", "team"];
	const settled = await Promise.allSettled(labels.map(async (label) => read(servers.client(label))));
	const out: BothRead<T> = { ok: [], failed: [] };
	for (const [i, result] of settled.entries()) {
		const label = labels[i]!;
		if (result.status === "fulfilled") out.ok.push({ label, value: result.value });
		else if (result.reason instanceof ApiError) out.failed.push({ label, error: result.reason });
		else throw result.reason;
	}
	if (out.ok.length === 0) {
		throw new AppError(out.failed.map(({ label, error }) => `the ${servers.describe(label)} server failed: ${firstLine(error)}`).join("; "));
	}
	return out;
}

function firstLine(err: Error): string {
	return err.message.split("\n")[0] ?? "";
}

/** Name each failed server on stderr and make the command exit 1. Called after the other server's rows print. */
function reportFailed<T>(ctx: ApiCtx, servers: Servers, both: BothRead<T>): void {
	const shown = both.ok.map(({ label }) => label).join(" and ");
	for (const { label, error } of both.failed) {
		process.stderr.write(`error: the ${label} server (${servers.config[label]?.url ?? ""}) failed: ${firstLine(error)}; showing ${shown} only\n`);
	}
	if (both.failed.length > 0) ctx.exit = 1;
}

function serversOf(ctx: ApiCtx): Servers {
	if (!ctx.servers) throw new AppError("a merged read needs a home and a team server");
	return ctx.servers;
}

/** The night lock, read from home alone, and only when home answered the command's own read. */
async function homeLock<T>(servers: Servers, both: BothRead<T>): Promise<NightLock | null | undefined> {
	if (!both.ok.some(({ label }) => label === "home")) return undefined;
	return nightLockForLine(() => servers.client("home").night());
}

export async function mergedNext(ctx: ApiCtx): Promise<void> {
	const servers = serversOf(ctx);
	const both = await readBoth(servers, (client) => client.next());
	const tagged: LabelledItem[] = both.ok.flatMap(({ label, value }) => value.items.map((item) => ({ ...item, server: label })));
	// The usage line is this machine's, so it prints once over both queues.
	const items = criticalOnlyNext(tagged, ctx.mode);
	if (ctx.mode === "human" || ctx.mode === "table") {
		const lock = await homeLock(servers, both);
		if (lock) print(nightLine(lock));
		const home = both.ok.find(({ label }) => label === "home");
		const banner = home ? triageBanner(home.value.triage_count) : null;
		if (banner) print(banner);
	}
	print(renderLabelledItems(items, ctx.mode));
	reportFailed(ctx, servers, both);
}

export async function mergedStatus(ctx: ApiCtx): Promise<void> {
	const servers = serversOf(ctx);
	const both = await readBoth(servers, (client) => client.status());
	const reports = both.ok.map(({ label, value }) => ({ label, report: value.status as StatusReport }));
	// T3 is this machine's, and its threads are home's builders, so they attach to home's report only.
	const home = reports.find(({ label }) => label === "home");
	if (home) await attachT3Threads(home.report, apiT3RowSource(servers.client("home")));
	const lock = await homeLock(servers, both);
	if (ctx.mode === "json") {
		const bodies = reports.map(({ label, report }) => {
			const { night_lock: _lock, ...body } = JSON.parse(statusJson(report)) as Record<string, unknown>;
			return { server: label, ...body };
		});
		print(JSON.stringify({ night_lock: lock ? { until: lock.until } : null, servers: bodies }, null, 2));
	} else {
		const out = lock ? [nightLine(lock)] : [];
		const blocks = reports.map(({ label, report }) => `[${label}]\n\n${renderStatusReport(report)}`);
		print([...out, blocks.join("\n\n")].join("\n"));
	}
	reportFailed(ctx, servers, both);
}

export async function mergedInflight(ctx: ApiCtx): Promise<void> {
	const servers = serversOf(ctx);
	const both = await readBoth(servers, async (client) => {
		const [spinoffs, leases, projects] = await Promise.all([client.spinoffs({}), client.leases(), client.projects()]);
		return composeInflight({ spinoffs: spinoffs.spinoffs, leases: leases.leases, projects: projects.projects, only: null });
	});
	emitMergedInflight(both.ok.map(({ label, value }) => ({ server: label, view: value })), ctx.mode, print);
	reportFailed(ctx, servers, both);
}
