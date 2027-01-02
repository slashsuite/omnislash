


export interface AgentRow {
  id: string;
  ticket: string | null;
  branch: string | null;
  status: string;
  /** T3's run word (1189), present for a `t3` row the mirror has reached; separate from `status` on the
   *  wire and joined only for the human line. Optional: a snapshot from an older host lacks the field. */
  run?: string | null;
  note?: string | null;
  team?: string | null;
}

interface InFlightPr {
  pr: string;
  title: string | null;
  url: string | null;
  state: "authoring" | "waiting-review" | "addressing-comments";
  additions: number;
  deletions: number;
  branch_age_days: number | null;
}

interface OpenItem {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  block_reason: string | null;
  block_owner: string | null;
  today_rank: number | null;
  team?: string | null;
}

export interface StatusSnapshot {
  agents: AgentRow[];
  needs_review: AgentRow[];
  working: AgentRow[];
  in_flight_prs: InFlightPr[];
  blocked: OpenItem[];
  focus: OpenItem[];


  frontier: { takeable: { id: number; title: string; url?: string | null }[]; blocked: number } | null;
  journal: { type: string; text: string; about?: string | null }[];
}

interface Spinoff {
  id: number;
  ticket_ref: string;
  /** The ob ITEM this row serves (1163); `ticket_ref` is only the ref it was DISPATCHED with, which for a
   *  hand-charted ticket is its wayfinder number rather than the mirror's id. Optional: a row from an API
   *  host older than 0032 has no such field. */
  item_id?: string | null;
  branch: string;
  status: string;
  phase?: string | null;
  verdict?: string | null;
}

interface StandupDoc {
  date: string;
  generated_md: string | null;
  edited_md: string | null;
  effective_md: string | null;
  status: string;
  generated_at: string | null;
  edited_at: string | null;
  posted_at: string | null;
}



interface WhatsappFeedItem {
  chat_jid: string;
  name: string;
  preview: string | null;
  ts: string | null;
  is_from_me: number;
  person_id: number | null;
  id: string;
  media_type: string | null;
  media_desc: string | null;
  transcript: string | null;
  hidden: boolean;
  ai_disabled: boolean;
  favorite: boolean;
  status: string | null;
}


interface WhatsappStatusItem {
  id: string;
  chat_jid: string;
  sender_jid: string;
  sender: string;
  ts: string;
  media_type: string | null;
  content: string | null;
  favorite: boolean;
}


interface WhatsappStatusPerson {
  sender_jid: string;
  name: string;
  favorite: boolean;
  latest_ts: string;
  items: WhatsappStatusItem[];
}




interface ItemDetailLink {
  rel_type: string;
  other: string;
  direction: "out" | "in";
}

interface ItemDetailEvent {
  id: number;
  ts: string;
  source: string | null;
  type: string | null;
  actor: string | null;
  cause: string | null;
}

interface ItemDetailPr {
  pr: string;
  url: string | null;
  latest_type: string | null;
  ts: string | null;
}

interface ItemDetailLinear {
  linear_id: string | null;
  url: string | null;
  cached_title: string | null;
  cached_state: string | null;
}

export interface TicketRow {
  id: string;
  ref: string | null;
  title: string;
  status: string;
}

export interface TicketProgress {
  runId?: number | null;
  complexity?: number | null;
  tier?: string | null;
  phase: string | null;
  verdict: string | null;
  reason: string | null;
  agent: string | null;
  blockers: string[];
  decision: "owner" | "merge" | null;
}

export interface TicketContext {
  current: TicketProgress;
  parents: TicketRow[];
  epic: { done: number; members: (TicketRow & TicketProgress)[] } | null;
  directory?: TicketRow[];
}

export interface ItemDetail {
  context?: TicketContext;
  decisions?: {
    kind: "transition" | "priority";
    ts: string;
    who: string;
    from: string;
    to: string;
    note: string | null;
    spinoff_row: number | null;
    event: string | null;
  }[];
  id: string;
  ref?: string | null;
  type: string;
  title: string;
  status: string;
  priority: string | null;
  effective_priority: string;
  /** OS-216: the open item this one blocks that raised its effective priority, when one did. */
  raised_by?: string;
  today_rank: number | null;
  project: string | null;
  kind: string | null;
  block_reason: string | null;
  block_owner: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  body: string | null;
  tags: string[];
  links: ItemDetailLink[];
  linear: ItemDetailLinear | null;
  detail: Record<string, string | number | boolean | null> | null;
  events: ItemDetailEvent[];
  prs: ItemDetailPr[];
  /** Valid next statuses per the per-type/kind state model — drives which action buttons enable. */
  valid_next: string[];
}

export interface Snapshot {
  at: string;
  status: StatusSnapshot;
  standupDoc: StandupDoc | null;
  lastStandupAt: string | null;
  spinoffs: Spinoff[];
  agents: AgentRow[];
  whatsapp: WhatsappFeedItem[];
  whatsappStatus: WhatsappStatusPerson[];
  alertCount: number;
  alertCountsByTeam?: Record<string, number>;
  branchAgeMax: number;
  /** OS-25: the item count and latest updated_at. Any item write moves it (an `ob order` stamps the moved item), so the
   *  Queue page re-reads its list when it changes. Optional: an API host older than OS-25 sends none. */
  itemsStamp?: string;
  /** OS-241: the decision count and newest id; an `ob spinoff check` moves it, so the Machine page re-reads. Optional: an older API host sends none. */
  decisionsStamp?: string;
  /** OS-312: the scheduled job count, newest job updated_at and newest run id; a job write or a run moves it, so /schedules re-reads. Optional: an older API host sends none. */
  schedulesStamp?: string;
}
