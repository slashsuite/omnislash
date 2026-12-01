// Rows for the merged-read tests: two queues, two status snapshots and two sets of in-flight rows and leases, one
// per server, each telling which server it came from.
import { nextItem, type TwoServers } from "./two-servers.ts";

function spinoff(id: number, ticket: string, status: string, user: string, thread: string): Record<string, unknown> {
	return {
		id,
		ticket_ref: ticket,
		repo: "repo",
		branch: ticket.toLowerCase(),
		worktree: "",
		mode: "interactive",
		brief: "",
		status,
		error: null,
		agent_id: ticket.toLowerCase(),
		request_at: "",
		launched_at: null,
		dispatched_by: user,
		dispatcher_thread_id: thread,
	};
}

function lease(resource: string, holder: string): Record<string, unknown> {
	return { resource, holder, acquired_at: null, heartbeat_at: null, ttl_s: 600, expires_at: null, expired: false };
}

/** Fill both fake servers: home holds OB rows, team holds SS rows; home has a night lock far in the future. */
export function fillBoth(s: TwoServers): void {
	s.home.projects.push({ id: "personal", name: "personal", key: "OB" });
	s.team.projects.push({ id: "slashslash", name: "slashslash", key: "SS" });
	s.home.next = { items: [nextItem("OB-1", "home first", "high", "personal"), nextItem("OB-22", "home second", "medium", "personal")], triage_count: 2 };
	s.team.next = { items: [nextItem("SS-3", "team first", "high", "slashslash"), nextItem("SS-4", "a longer team title", "low", "slashslash")], triage_count: 5 };
	s.home.spinoffs = [spinoff(1, "OB-1", "launched", "alice", "th-home")];
	s.team.spinoffs = [spinoff(7, "SS-3", "pending", "bob", "th-team"), spinoff(8, "SS-4", "merged", "bob", "th-team")];
	s.home.leases = [lease("ticket:OB-1", "ob-1")];
	s.team.leases = [lease("repo:slashslash", "ss-3")];
}
