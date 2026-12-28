import { setup } from "xstate";
import { decide, type Decision } from "./decide";
import {
  baselineChecks,
  freezeChecks,
  intakeChecks,
  signatureCheck,
  staffingChecks,
  validDate,
  type Check,
  type ReleaseFacts,
} from "./release-checks";

const stages = {
  intake: 1,
  current_process: 2,
  scoping: 3,
  scoped_gate: 4,
  steering: 5,
  steering_wait: 5,
  steering_review: 5,
  steering_sponsor: 5,
  steering_dispute: 5,
  steering_started: 5,
  steering_staffed: 5,
  build: 6,
  closed: null,
} as const;
export type FlowState = keyof typeof stages;
export function stageNumber(state: FlowState) {
  return stages[state];
}
export type Role =
  | "requester"
  | "sponsor"
  | "business_owner"
  | "pm"
  | "io"
  | "deputy_io"
  | "architect"
  | "steering_chair"
  | "steering_recorder"
  | "process_owner"
  | "data_owner";
export const FLOW_ACTORS = {
  cancel: ["sponsor"],
  start_discovery: ["sponsor"],
  accept_provider: ["steering_chair"],
  send_back: ["sponsor"],
  reject: ["sponsor"],
  agree_baseline: ["business_owner"],
  freeze: ["pm"],
  plan_signed: ["business_owner", "io", "deputy_io"],
  refuse_plan: ["business_owner", "io", "deputy_io"],
  start: ["steering_recorder"],
  wait: ["steering_recorder"],
  ceo: ["steering_recorder"],
  review_due: ["system"],
  keep_waiting: ["sponsor"],
  steering_close: ["sponsor"],
  ceo_start: ["steering_chair"],
  ceo_wait: ["steering_chair"],
  dispute_missed: ["system"],
  confirm_staffing: ["architect"],
  slip: ["architect", "system"],
  tickets_created: ["architect"],
} satisfies Record<string, (Role | "system")[]>;
type Event = keyof typeof FLOW_ACTORS;
export type FlowMove = {
  type: Event;
  actor: { kind: "person"; roles: Role[]; deputy?: "project" } | { kind: "system" };
  on: string;
  reason?: string;
  nextReviewOn?: string;
  nextDeadline?: string;
};
export type FlowDecision = Decision & { checks?: Check[] };

export const RELEASE_FLOW_EDGES: Readonly<Record<FlowState, Readonly<Partial<Record<Event, FlowState>>>>> = {
  intake: {
    start_discovery: "current_process",
    accept_provider: "scoping",
    send_back: "intake",
    reject: "closed",
    cancel: "closed",
  },
  current_process: { agree_baseline: "scoping", cancel: "closed" },
  scoping: { freeze: "scoped_gate", cancel: "closed" },
  scoped_gate: { plan_signed: "steering", refuse_plan: "scoping", cancel: "closed" },
  steering: { start: "steering_started", wait: "steering_wait", ceo: "steering_dispute", cancel: "closed" },
  steering_wait: { review_due: "steering_review", cancel: "closed" },
  steering_review: { start: "steering_started", wait: "steering_sponsor", ceo: "steering_dispute", cancel: "closed" },
  steering_sponsor: { keep_waiting: "steering_wait", steering_close: "closed", cancel: "closed" },
  steering_dispute: {
    ceo_start: "steering_started",
    ceo_wait: "steering_wait",
    dispute_missed: "steering_dispute",
    cancel: "closed",
  },
  steering_started: { confirm_staffing: "steering_staffed", slip: "steering", cancel: "closed" },
  steering_staffed: { tickets_created: "build", slip: "steering", cancel: "closed" },
  build: {},
  closed: {},
};
export const releaseFlowMachine = setup({ types: { events: {} as { type: Event } } }).createMachine({
  id: "release-flow",
  initial: "intake",
  states: Object.fromEntries(Object.entries(RELEASE_FLOW_EDGES).map(([state, on]) => [state, { on }])),
});

function authorized({ actor, type }: FlowMove, facts: ReleaseFacts) {
  const allowed: (Role | "system")[] = FLOW_ACTORS[type];
  if (actor.kind === "system") return allowed.includes("system");
  if (type === "start_discovery" && !facts.sponsorAssignedByCeo)
    return facts.sponsorAssignedByCeo === false && !actor.deputy && actor.roles.includes("pm");
  if (actor.deputy && (type === "ceo_start" || type === "ceo_wait")) return false;
  return actor.roles.some(
    (role) => allowed.includes(role) && !(actor.deputy && (role === "io" || role === "deputy_io")),
  );
}

function inputGap(from: string, m: FlowMove, f: ReleaseFacts) {
  if (!validDate(m.on)) return "Move needs a valid date";
  if (
    ["cancel", "send_back", "reject", "refuse_plan", "keep_waiting", "steering_close"].includes(m.type) &&
    !m.reason?.trim()
  )
    return "A reason is required";
  if ((m.type === "wait" && from === "steering") || m.type === "keep_waiting" || m.type === "ceo_wait") {
    if (!validDate(m.nextReviewOn) || m.nextReviewOn <= m.on) return "Next review must be after the move date";
  }
  if (m.type === "ceo" || m.type === "dispute_missed") {
    if (!validDate(m.nextDeadline) || m.nextDeadline <= m.on) return "Next deadline must be after the move date";
  }
  switch (m.type) {
    case "accept_provider":
      if (!f.provider) return "Only a provider project can skip current process";
      break;
    case "review_due":
      if (!validDate(f.nextReviewOn) || m.on < f.nextReviewOn) return "Review is not due";
      break;
    case "ceo_start":
    case "ceo_wait":
      if (!validDate(f.deadline) || m.on > f.deadline) return "Decision needs an active dispute deadline";
      break;
    case "dispute_missed":
      if (!validDate(f.deadline) || m.on <= f.deadline) return "Dispute deadline has not passed";
      break;
  }
}
const checksByEvent: Partial<Record<Event, (f: ReleaseFacts) => Check[]>> = {
  start_discovery: intakeChecks,
  agree_baseline: baselineChecks,
  freeze: freezeChecks,
  plan_signed: signatureCheck,
  confirm_staffing: staffingChecks,
};
export function decideFlow(from: string, move: FlowMove, facts: ReleaseFacts): FlowDecision {
  const event = move.type;
  const edge = decide(releaseFlowMachine, from, event);
  if (!edge.ok) return edge;
  const refuse = (checks: Check[]): FlowDecision => ({
    ok: false,
    why: "guard",
    from,
    event,
    checks,
    message: checks.map((c) => c.label + " (" + c.id + "): " + c.gaps.join(", ")).join("; "),
  });
  const gap = authorized(move, facts) ? inputGap(from, move, facts) : "Actor cannot perform " + event;
  if (gap) return refuse([{ id: event, label: event, pass: false, gaps: [gap] }]);
  const failed = checksByEvent[event]?.(facts).filter((c) => !c.pass) ?? [];
  return failed.length ? refuse(failed) : edge;
}
