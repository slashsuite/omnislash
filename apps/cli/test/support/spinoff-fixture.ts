// A drain's worth of spinoff routes on one fake server (two-servers.ts): one queued row whose repo has no checkout
// here, so it is claimed and stamped failed, and one row left queued under another session's hold. Nothing launches.
import { ErrorAnswer, type TwoServers } from "./two-servers.ts";

type Fake = TwoServers["home"];

/** One spinoff row as the API answers it. */
export function spinoffRow(id: number, ticket: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		ticket_ref: ticket,
		repo: "no-checkout-here",
		branch: ticket.toLowerCase(),
		worktree: "",
		mode: "interactive",
		brief: "",
		status: "pending",
		error: null,
		agent_id: null,
		request_at: "2026-12-01T00:00:00Z",
		launched_at: null,
		input_tokens: null,
		output_tokens: null,
		cache_creation_tokens: null,
		cache_read_tokens: null,
		total_tokens: null,
		base_sha: null,
		reported_at: null,
		launcher: null,
		launch_attempts: 0,
		session_id: null,
		engine: null,
		t3_thread_id: null,
		t3_run_id: null,
		item_id: null,
		tier: null,
		model: null,
		effort: null,
		...extra,
	};
}

/** Answer reclaim, launchable, claim and stamp on `fake` with two rows named `<key>-7` and `<key>-8`. */
export function fillSpinoffs(fake: Fake, key: string): void {
	const launch = spinoffRow(7, `${key}-7`);
	const held = spinoffRow(8, `${key}-8`);
	fake.routes.set("POST /spinoffs/reclaim", () => ({ reclaimed: [] }));
	fake.routes.set("POST /spinoffs/launchable", () => ({
		active: 1,
		remaining_pending: 2,
		rows: [
			{ row: launch, ticket_title: "a row with no checkout", hold: null },
			{ row: held, ticket_title: "a held row", hold: { resource: `ticket:${key}-8`, holder: "someone-else" } },
		],
	}));
	fake.routes.set("POST /spinoffs/claim", (body) => ({ claimed: body.id === 7 ? { ...launch, status: "launching" } : null, error: null }));
	fake.routes.set("POST /spinoffs/stamp", (body) => ({ id: body.id }));
}

/** A handed-off row `<key>-5` (id 5) whose ticket is done, so reconcile lands it; `refuse` makes the land fail. */
export function fillLanding(fake: Fake, key: string, refuse = false): void {
	const row = spinoffRow(5, `${key}-5`, { status: "ready-for-gate", base_sha: "abc1234" });
	fake.routes.set("GET /spinoffs", (_body, search) => ({ spinoffs: new URLSearchParams(search).get("status") === "ready-for-gate" ? [row] : [] }));
	fake.routes.set("GET /items", (_body, search) =>
		({ items: new URLSearchParams(search).get("status") === "done" ? [{ id: `${key.toLowerCase()}-5`, ref: `${key}-5` }] : [] }),
	);
	fake.routes.set("POST /spinoffs/land", () => (refuse ? new ErrorAnswer(500, "internal", "the land was refused") : { landed: true, blocked: null }));
}

/** Make every stamp on `fake` fail, so a failed launch is reported as not recorded. */
export function refuseStamps(fake: Fake): void {
	fake.routes.set("POST /spinoffs/stamp", () => new ErrorAnswer(500, "internal", "the stamp was refused"));
}
