import { type AnySQLiteTable, type SQLiteColumnBuilderBase, sqliteTable, check, foreignKey, index, text, integer, primaryKey, blob, numeric, uniqueIndex } from "drizzle-orm/sqlite-core"
  import { getTableColumns, getTableName, sql } from "drizzle-orm"

export const item = sqliteTable("item", {
	id: text().primaryKey(),
	type: text().notNull(),
	title: text().notNull(),
	body: text(),
	status: text().notNull(),
	project_id: text("project_id").references(() => project.id),
	priority: integer(),
	today_rank: integer("today_rank"),
	block_reason: text("block_reason"),
	block_owner: text("block_owner"),
	created_at: text("created_at").notNull(),
	updated_at: text("updated_at").notNull(),
	closed_at: text("closed_at"),



	triage: integer().default(0),
	origin_repo: text("origin_repo"),




	ref: text(),



	queue_rank: integer("queue_rank"),
},
(table) => [
	index("idx_item_type_status").on(table.type, table.status, table.project_id, table.priority),
	uniqueIndex("idx_item_ref").on(table.ref),
]);



export const itemRef = sqliteTable("item_ref", {
	ref: text().primaryKey(),
	item_id: text("item_id").notNull().references(() => item.id, { onDelete: "cascade" } ),
	created_at: text("created_at").notNull(),
},
(table) => [
	index("idx_item_ref_item").on(table.item_id),
]);




export const refCounter = sqliteTable("ref_counter", {
	key: text().primaryKey(),
	next_seq: integer("next_seq").notNull(),
});

export const taskDetail = sqliteTable("task_detail", {
	item_id: text("item_id").primaryKey().references(() => item.id, { onDelete: "cascade" } ),
	points: integer(),
	lifecycle_state: text("lifecycle_state"),
	assignee: text(),
	pr_url: text("pr_url"),
	branch: text(),
});

export const linearRef = sqliteTable("linear_ref", {
	item_id: text("item_id").primaryKey().references(() => item.id, { onDelete: "cascade" } ),
	linear_id: text("linear_id"),
	url: text(),
	cached_title: text("cached_title"),
	cached_state: text("cached_state"),
	cached_priority: integer("cached_priority"),
	last_synced_at: text("last_synced_at"),
});

export const project = sqliteTable("project", {
	id: text().primaryKey(),
	name: text().notNull(),
	kind: text().notNull(),
	git_remote: text("git_remote"),
	created_at: text("created_at").notNull(),

	key: text(),

	icon: text(),
	display_name: text("display_name"),

	stage: text(),


	team_name: text("group_name"),


	status: text().default("active").notNull(),
},
(table) => [
	uniqueIndex("idx_project_key").on(table.key),
]);




export const team = sqliteTable("project_group", {
	name: text().primaryKey(),
	icon: text(),
	display_name: text("display_name"),
	created_at: text("created_at").notNull(),

	machines: text(),
});



export const teamHandoff = sqliteTable("team_handoff", {
	id: integer().primaryKey({ autoIncrement: true }),
	team: text().notNull(),
	role: text().notNull(),
	old_thread_id: text("old_thread_id"),
	body: text().notNull(),
	created_at: text("created_at").notNull(),
	consumed_at: text("consumed_at"),
	new_thread_id: text("new_thread_id"),
},
(table) => [
	index("idx_team_handoff_role").on(table.team, table.role, table.id),
]);







export const roleRun = sqliteTable("role_run", {
	id: integer().primaryKey({ autoIncrement: true }),
	team: text().notNull().references(() => team.name, { onDelete: "cascade" }),
	role: text().notNull(),
	thread_id: text("thread_id"),
	t3_host: text("t3_host").notNull(),

	machine: text("machine"),
	started_at: text("started_at").notNull(),
	last_activity_at: text("last_activity_at").notNull(),
	item_count: integer("item_count"),
	context_tokens: integer("context_tokens"),
	ended_at: text("ended_at"),
	end_reason: text("end_reason"),

	successor_note: text("successor_note"),
	note_at: text("note_at"),
	note_shown_at: text("note_shown_at"),

	missing_since: text("missing_since"),
},
(table) => [
	uniqueIndex("idx_role_run_open")
		.on(table.team, table.role)
		.where(sql`ended_at IS NULL`),
]);






export const roleMessage = sqliteTable("role_message", {
	id: integer().primaryKey({ autoIncrement: true }),
	team: text().notNull().references(() => team.name, { onDelete: "cascade" }),
	role: text().notNull(),
	from_actor: text("from_actor").notNull(),
	kind: text().notNull(),
	ref: text(),
	body: text().notNull(),
	client_key: text("client_key"),
	created_at: text("created_at").notNull(),
	read_at: text("read_at"),
	read_by: text("read_by"),
	withdrawn_at: text("withdrawn_at"),

	architect_intent: text("architect_intent"),
	project_id: text("project_id"),
	item_id: text("item_id"),
	stale_occurrence: text("stale_occurrence"),
},
(table) => [
	uniqueIndex("idx_role_message_client_key").on(table.client_key),
	index("idx_role_message_unread").on(table.team, table.role, table.read_at, table.id),
]);





export const roleStep = sqliteTable("role_step", {
	id: integer().primaryKey({ autoIncrement: true }),
	team: text().notNull().references(() => team.name, { onDelete: "cascade" }),
	role: text().notNull(),
	body: text().notNull(),
	ticket_ref: text("ticket_ref"),
	written_by_run: integer("written_by_run"),
	created_at: text("created_at").notNull(),
	sent_runs: text("sent_runs").notNull().default("[]"),
	closed_at: text("closed_at"),
	close_reason: text("close_reason"),
	close_note: text("close_note"),
},
(table) => [
	index("idx_role_step_open").on(table.team, table.role, table.closed_at, table.id),
]);







export const scheduledJob = sqliteTable("scheduled_job", {
	id: integer().primaryKey({ autoIncrement: true }),
	name: text().notNull(),
	enabled: integer().notNull().default(1),
	schedule_kind: text("schedule_kind").notNull(),
	schedule_expr: text("schedule_expr").notNull(),
	target_kind: text("target_kind").notNull(),
	team: text().references(() => team.name, { onDelete: "cascade" }),
	role: text(),
	prompt: text(),
	command: text(),
	cwd: text(),
	host: text(),
	respect_good_night: integer("respect_good_night").notNull().default(1),
	next_run_at: text("next_run_at"),
	last_run_at: text("last_run_at"),
	last_status: text("last_status"),
	last_error: text("last_error"),
	created_at: text("created_at").notNull(),
	updated_at: text("updated_at").notNull(),
	only_while_building: integer("only_while_building").notNull().default(0),
},
(table) => [
	uniqueIndex("idx_scheduled_job_name").on(table.name),
	index("idx_scheduled_job_due").on(table.enabled, table.next_run_at),
]);



export const scheduledJobRun = sqliteTable("scheduled_job_run", {
	id: integer().primaryKey({ autoIncrement: true }),
	job_id: integer("job_id").notNull().references(() => scheduledJob.id, { onDelete: "cascade" }),
	started_at: text("started_at").notNull(),
	finished_at: text("finished_at"),
	status: text().notNull(),
	host: text(),
	exit_code: integer("exit_code"),
	output_tail: text("output_tail"),
	role_message_id: integer("role_message_id"),
},
(table) => [
	index("idx_scheduled_job_run_job").on(table.job_id, table.id),
]);





export const nightLock = sqliteTable("night_lock", {
	user: text().primaryKey(),
	until_at: text("until_at").notNull(),
	started_at: text("started_at").notNull(),
	started_host: text("started_host").notNull(),
	ended_at: text("ended_at"),
	end_reason: text("end_reason"),
});




export const flakeHold = sqliteTable("flake_hold", {
	machine: text().primaryKey(),
	aliases: text().notNull().default(""),
	reason: text().notNull(),
	set_by: text("set_by").notNull(),
	set_at: text("set_at").notNull(),
});





export const tournament = sqliteTable("tournament", {
	id: integer().primaryKey({ autoIncrement: true }),
	subject: text().notNull(),
	repo: text().notNull(),
	ref: text(),
	criteria: text().notNull(),
	status: text().notNull(),
	picked: text(),
	picked_note: text("picked_note"),
	picked_at: text("picked_at"),
	created_at: text("created_at").notNull(),
	updated_at: text("updated_at").notNull(),
},
(table) => [
	index("idx_tournament_repo").on(table.repo, table.id),
]);

export const tournamentCandidate = sqliteTable("tournament_candidate", {
	id: integer().primaryKey({ autoIncrement: true }),
	tournament_id: integer("tournament_id").notNull(),
	key: text().notNull(),
	label: text(),
	images: text().notNull(),
	revises: text(),
	created_at: text("created_at").notNull(),
},
(table) => [
	uniqueIndex("idx_tournament_candidate_key").on(table.tournament_id, table.key),
]);

export const tournamentMatch = sqliteTable("tournament_match", {
	id: integer().primaryKey({ autoIncrement: true }),
	tournament_id: integer("tournament_id").notNull(),
	name: text().notNull(),
	round: text().notNull(),
	x: text().notNull(),
	y: text().notNull(),
	winner: text().notNull(),
	tally: text(),
	position: integer().notNull(),
	recorded_at: text("recorded_at").notNull(),
},
(table) => [
	uniqueIndex("idx_tournament_match_name").on(table.tournament_id, table.name),
]);

export const tournamentCall = sqliteTable("tournament_call", {
	id: integer().primaryKey({ autoIncrement: true }),
	match_id: integer("match_id").notNull(),
	persona: text().notNull(),
	model: text(),
	fallback: integer(),
	order_n: integer("order_n").notNull(),
	a: text().notNull(),
	b: text().notNull(),
	winner_key: text("winner_key").notNull(),
	why: text(),
	changes: text(),
	scores: text().notNull(),
},
(table) => [
	index("idx_tournament_call_match").on(table.match_id, table.id),
]);



export const githubDelivery = sqliteTable("github_delivery", {
	delivery_id: text("delivery_id").primaryKey(),
	event: text().notNull(),
	received_at: text("received_at").notNull(),
});




export const ciMainNotice = sqliteTable("ci_main_notice", {
	run_id: text("run_id").primaryKey(),
	repo: text().notNull(),
	workflow_id: text("workflow_id").notNull(),
	workflow: text().notNull(),
	conclusion: text().notNull(),
	sha: text(),
	run_url: text("run_url"),
	target: text(),
	told_at: text("told_at").notNull(),
	recovered_at: text("recovered_at"),
	ticket_id: text("ticket_id"),
},
(table) => [
	index("idx_ci_main_notice_open").on(table.repo, table.workflow_id, table.recovered_at),
]);

export const tag = sqliteTable("tag", {
	id: integer().primaryKey({ autoIncrement: true }),
	name: text().notNull().unique(),
});

export const itemTag = sqliteTable("item_tag", {
	itemId: text("item_id").notNull().references(() => item.id, { onDelete: "cascade" } ),
	tagId: integer("tag_id").notNull().references(() => tag.id, { onDelete: "cascade" } ),
},
(table) => [
	index("idx_item_tag_tag").on(table.tagId),
	primaryKey({ columns: [table.itemId, table.tagId], name: "item_tag_item_id_tag_id_pk"})
]);

export const itemLink = sqliteTable("item_link", {
	fromItem: text("from_item").notNull().references(() => item.id, { onDelete: "cascade" } ),
	toItem: text("to_item").notNull().references(() => item.id, { onDelete: "cascade" } ),
	relType: text("rel_type").notNull(),
	position: integer(),
},
(table) => [
	index("idx_item_link_to").on(table.toItem),
	index("idx_item_link_from").on(table.fromItem),
	primaryKey({ columns: [table.fromItem, table.toItem, table.relType], name: "item_link_from_item_to_item_rel_type_pk"})
]);

export const skillCursor = sqliteTable("skill_cursor", {
	skill: text().notNull(),
	key: text().notNull(),
	value: text(),
	updatedAt: text("updated_at").notNull(),
},
(table) => [
	primaryKey({ columns: [table.skill, table.key], name: "skill_cursor_skill_key_pk"})
]);

export const config = sqliteTable("config", {
	key: text().primaryKey(),
	value: text(),
});

export const event = sqliteTable("event", {
	id: integer().primaryKey({ autoIncrement: true }),
	ts: text().notNull(),
	source: text(),
	type: text(),
	item_id: text("item_id").references(() => item.id, { onDelete: "set null" } ),
	actor: text(),
	cause: text(),
	payload: text(),
},
(table) => [
	index("idx_event_source_type_ts").on(table.source, table.type, table.ts),
	index("idx_event_item_type_ts").on(table.item_id, table.type, table.ts),
]);

export const lease = sqliteTable("lease", {
	resource: text().primaryKey(),
	holder: text(),
	acquired_at: text("acquired_at"),
	ttl_s: integer("ttl_s"),
	heartbeat_at: text("heartbeat_at"),
});

export const itemFtsData = sqliteTable("item_fts_data", {
	id: integer().primaryKey(),
	block: blob(),
});

export const itemFtsIdx = sqliteTable("item_fts_idx", {
	segid: numeric().notNull(),
	term: numeric().notNull(),
	pgno: numeric(),
},
(table) => [
	primaryKey({ columns: [table.segid, table.term], name: "item_fts_idx_segid_term_pk"})
]);

export const itemFtsContent = sqliteTable("item_fts_content", {
	id: integer().primaryKey(),
	c0: numeric(),
	c1: numeric(),
	c2: numeric(),
});

export const itemFtsDocsize = sqliteTable("item_fts_docsize", {
	id: integer().primaryKey(),
	sz: blob(),
});

export const itemFtsConfig = sqliteTable("item_fts_config", {
	k: numeric().primaryKey().notNull(),
	v: numeric(),
});

export const alertAck = sqliteTable("alert_ack", {
	alert_key: text("alert_key").primaryKey(),
	state_hash: text("state_hash"),
	snoozed_at: text("snoozed_at").notNull(),
});

export const roadmapDetail = sqliteTable("roadmap_detail", {
	itemId: text("item_id").primaryKey().references(() => item.id, { onDelete: "cascade" } ),
	targetDate: text("target_date"),
	sourceRef: text("source_ref"),
	owner: text(),
});

export const decisionDetail = sqliteTable("decision_detail", {
	item_id: text("item_id").primaryKey().references(() => item.id, { onDelete: "cascade" } ),
	context: text(),
	choice: text(),
	rationale: text(),
	alternatives: text(),
	decided_at: text("decided_at"),

	doubt: text(),
	undo: text(),
});

export const planningDetail = sqliteTable("planning_detail", {
	revision: integer("revision").notNull().default(1),
	item_id: text("item_id").primaryKey().references(() => item.id, { onDelete: "cascade" }),
	kind: text("kind").notNull(),
	initiative: text("initiative").notNull(),
	release: text("release").notNull(),
	key: text("key").notNull(),
	blocking: integer("blocking"),
	owner: text("owner"),
	due: text("due"),
	scope_state: text("scope_state"),
	priority: text("priority"),
	scope_key: text("scope_key"),
	step: integer("step"),
	covers: text("covers"),
	test_key: text("test_key"),
	resolution: text("resolution"),
}, (table) => [
	uniqueIndex("idx_planning_key").on(table.initiative, table.key),
]);

export const learningDetail = sqliteTable("learning_detail", {
	item_id: text("item_id").primaryKey().references(() => item.id, { onDelete: "cascade" } ),
	kind: text(),
	progress: text(),
	source: text(),
	why: text(),
});

export const capability = sqliteTable("capability", {
	key: text().primaryKey(),
	name: text().notNull(),
	provider_kind: text().notNull(),
	provider: text(),
	state: text().notNull(),
	proposal_initiative: text(),
	proposal_by: text(),
	proposal_on: text(),
	recorded_by: text().notNull(),
	recorded_on: text().notNull(),
	updated_by: text(),
	updated_on: text(),
	created_at: text().notNull(),
	updated_at: text().notNull(),
});

export const capabilityNeed = sqliteTable("capability_need", {
	id: integer().primaryKey(),
	capability: text().notNull().references(() => capability.key, { onDelete: "cascade" }),
	initiative: text().notNull(),
	release: text().notNull(),
	recorded_by: text().notNull(),
	recorded_on: text().notNull(),
	confirmed_by: text(),
	confirmed_on: text(),
	confirmed_stage: text(),
}, (table) => [
	uniqueIndex("idx_capability_need").on(table.capability, table.initiative, table.release),
]);

export const testUser = sqliteTable("test_user", {
	id: integer().primaryKey({ autoIncrement: true }),
	label: text().notNull().unique(),
	email: text(),
	role: text(),
	workspace: text(),
	env: text(),
	secret_ref: text("secret_ref"),
	notes: text(),
	secret_set_at: text("secret_set_at"),
	last_used: text("last_used"),
});

export const prComment = sqliteTable("pr_comment", {
	id: text().primaryKey(),
	pr: text().notNull(),
	repo: text(),
	author: text(),
	kind: text(),
	path: text(),
	state: text(),
	body: text(),
	afterReady: integer("after_ready"),
	bot: integer(),
	createdAt: text("created_at"),
},
(table) => [
	index("idx_pr_comment_author").on(table.author),
	index("idx_pr_comment_pr").on(table.pr),
]);

export const prCommentFtsData = sqliteTable("pr_comment_fts_data", {
	id: integer().primaryKey(),
	block: blob(),
});

export const prCommentFtsIdx = sqliteTable("pr_comment_fts_idx", {
	segid: numeric().notNull(),
	term: numeric().notNull(),
	pgno: numeric(),
},
(table) => [
	primaryKey({ columns: [table.segid, table.term], name: "pr_comment_fts_idx_segid_term_pk"})
]);

export const prCommentFtsContent = sqliteTable("pr_comment_fts_content", {
	id: integer().primaryKey(),
	c0: numeric(),
	c1: numeric(),
});

export const prCommentFtsDocsize = sqliteTable("pr_comment_fts_docsize", {
	id: integer().primaryKey(),
	sz: blob(),
});

export const prCommentFtsConfig = sqliteTable("pr_comment_fts_config", {
	k: numeric().primaryKey().notNull(),
	v: numeric(),
});

export const person = sqliteTable("person", {
	id: integer().primaryKey({ autoIncrement: true }),
	real_name: text("real_name").notNull(),
	role: text(),
	github_login: text("github_login"),
	linear_user_id: text("linear_user_id"),
	linear_name: text("linear_name"),
	slack_user_id: text("slack_user_id"),
	slack_handle: text("slack_handle"),
	email: text(),
	notes: text(),
	created_at: text("created_at").notNull(),
	updated_at: text("updated_at").notNull(),

	whatsapp_jid: text("whatsapp_jid"),

	relationship: text("relationship"),
	comms_style: text("comms_style"),
	comms_notes: text("comms_notes"),


	id_number: text("id_number"),
},
(table) => [

	uniqueIndex("idx_person_slack").on(table.slack_user_id).where(sql`slack_user_id IS NOT NULL`),
	uniqueIndex("idx_person_linear").on(table.linear_user_id).where(sql`linear_user_id IS NOT NULL`),
	uniqueIndex("idx_person_github").on(table.github_login).where(sql`github_login IS NOT NULL`),
]);

export const agent = sqliteTable("agent", {
	id: text().primaryKey(),
	ticket: text(),
	worktree: text(),
	branch: text(),
	status: text(),
	started_at: text("started_at").notNull(),
	heartbeat_at: text("heartbeat_at").notNull(),
	ttl_s: integer("ttl_s").notNull(),
	note: text(),







	launcher: text(),





	session_id: text("session_id"),






	run: text(),
},
(table) => [
	index("idx_agent_heartbeat").on(table.heartbeat_at),
]);

export const spinoff = sqliteTable("spinoff", {
	id: integer().primaryKey({ autoIncrement: true }),
	ticket_ref: text("ticket_ref").notNull(),
	repo: text().notNull(),
	branch: text().notNull(),
	worktree: text().notNull(),
	mode: text().notNull(),
	brief: text().notNull(),
	status: text().notNull(),
	error: text(),
	agent_id: text("agent_id"),
	request_at: text("request_at").notNull(),
	launched_at: text("launched_at"),
	input_tokens: integer("input_tokens").default(0),
	output_tokens: integer("output_tokens").default(0),
	cache_creation_tokens: integer("cache_creation_tokens").default(0),
	cache_read_tokens: integer("cache_read_tokens").default(0),
	total_tokens: integer("total_tokens").default(0),




	base_sha: text("base_sha"),




	reported_at: text("reported_at"),






	launcher: text(),




	launch_attempts: integer("launch_attempts").default(0),




	session_id: text("session_id"),






	engine: text(),





	t3_thread_id: text("t3_thread_id"),



	t3_run_id: text("t3_run_id"),







	item_id: text("item_id"),




	tier: text(),



	model: text(),




	effort: text(),




	verdict: text(),
	verdict_reason: text("verdict_reason"),
	gate_line: text("gate_line"),




	trial_leg: text("trial_leg"),
	trial_model: text("trial_model"),



	note_error: text("note_error"),



	complexity: integer(),




	phase: text(),




	model_ask: text("model_ask"),


	dispatched_by: text("dispatched_by"),


	dispatcher_thread_id: text("dispatcher_thread_id"),



	t3_host: text("t3_host"),


	demo_before_sha: text("demo_before_sha"),

	output_style: text("output_style"),
},
(table) => [


	uniqueIndex("idx_spinoff_active")
		.on(table.ticket_ref)
		.where(sql`status IN ('pending', 'launching')`),
]);




export const spinoff_trial = sqliteTable("spinoff_trial", {
	id: integer().primaryKey({ autoIncrement: true }),
	name: text().notNull(),
	tier: text().notNull(),
	target: integer().notNull(),
	a_model: text("a_model").notNull(),
	a_effort: text("a_effort"),
	b_model: text("b_model").notNull(),
	b_effort: text("b_effort"),

	a_price: text("a_price"),
	b_price: text("b_price"),
	active: integer().default(1).notNull(),
	started_at: text("started_at").notNull(),
	ended_at: text("ended_at"),
	end_reason: text("end_reason"),


	complexity_from: integer("complexity_from"),
	complexity_to: integer("complexity_to"),
});





export const spinoff_trial_pair = sqliteTable("spinoff_trial_pair", {
	id: integer().primaryKey({ autoIncrement: true }),
	trial_id: integer("trial_id").notNull(),
	ticket_ref: text("ticket_ref").notNull(),
	repo: text().notNull(),
	row_a: integer("row_a"),
	row_b: integer("row_b"),
	label_a: text("label_a").notNull(),
	status: text().notNull(),
	seq: integer(),
	score_a: integer("score_a"),
	score_b: integer("score_b"),
	winner: text(),
	notes: text(),
	void_reason: text("void_reason"),
	a_handoff_at: text("a_handoff_at"),
	b_handoff_at: text("b_handoff_at"),
	a_sendbacks: integer("a_sendbacks").default(0),
	b_sendbacks: integer("b_sendbacks").default(0),
	legs: text(),

	feedback: text(),
	fixes: text(),
	opened_at: text("opened_at").notNull(),
	recorded_at: text("recorded_at"),
});

export const standup = sqliteTable("standup", {
	date: text().primaryKey(),
	generated_md: text("generated_md"),
	edited_md: text("edited_md"),
	status: text().default("generated").notNull(),
	generated_at: text("generated_at"),
	edited_at: text("edited_at"),
	posted_at: text("posted_at"),
});

export const itemFts = sqliteTable("item_fts", {
	itemId: numeric("item_id"),
	title: numeric(),
	body: numeric(),
	itemFts: numeric("item_fts"),
	rank: numeric(),
});

export const prCommentFts = sqliteTable("pr_comment_fts", {
	id: numeric(),
	body: numeric(),
	prCommentFts: numeric("pr_comment_fts"),
	rank: numeric(),
});



export const emailMessage = sqliteTable("email_message", {
	id: text().primaryKey(),
	thread_id: text("thread_id"),
	from_addr: text("from_addr"),
	to_addr: text("to_addr"),
	subject: text(),
	snippet: text(),
	body: text(),
	ts: text(),
	labels: text(),
	person_id: integer("person_id").references(() => person.id, { onDelete: "set null" }),
	raw: text(),

	account: text().notNull().default("personal"),
},
(table) => [
	index("idx_email_message_thread").on(table.thread_id),
	index("idx_email_message_ts").on(table.ts),
]);

export const calendarEvent = sqliteTable("calendar_event", {
	id: text().notNull(),
	calendar_id: text("calendar_id").notNull(),
	summary: text(),
	start_ts: text("start_ts"),
	end_ts: text("end_ts"),
	all_day: integer("all_day"),
	attendees: text(),
	recurring_event_id: text("recurring_event_id"),
	recurrence: text(),
	status: text(),
	person_id: integer("person_id").references(() => person.id, { onDelete: "set null" }),
	updated_ts: text("updated_ts"),
	raw: text(),
},
(table) => [
	index("idx_calendar_event_start").on(table.start_ts),
	primaryKey({ columns: [table.calendar_id, table.id], name: "calendar_event_calendar_id_id_pk" }),
]);




export const emailFtsData = sqliteTable("email_fts_data", {
	id: integer().primaryKey(),
	block: blob(),
});

export const emailFtsIdx = sqliteTable("email_fts_idx", {
	segid: numeric().notNull(),
	term: numeric().notNull(),
	pgno: numeric(),
},
(table) => [
	primaryKey({ columns: [table.segid, table.term], name: "email_fts_idx_segid_term_pk"})
]);

export const emailFtsContent = sqliteTable("email_fts_content", {
	id: integer().primaryKey(),
	c0: numeric(),
	c1: numeric(),
	c2: numeric(),
});

export const emailFtsDocsize = sqliteTable("email_fts_docsize", {
	id: integer().primaryKey(),
	sz: blob(),
});

export const emailFtsConfig = sqliteTable("email_fts_config", {
	k: numeric().primaryKey().notNull(),
	v: numeric(),
});

export const emailFts = sqliteTable("email_fts", {
	id: numeric(),
	subject: numeric(),
	body: numeric(),
	emailFts: numeric("email_fts"),
	rank: numeric(),
});





export const slackMessage = sqliteTable("slack_message", {
	id: integer().primaryKey({ autoIncrement: true }),
	ts: text().notNull(),
	channel: text().notNull(),
	channel_type: text("channel_type"),
	user: text(),
	text: text(),
	thread_ts: text("thread_ts"),
	permalink: text(),
	person_id: integer("person_id").references(() => person.id, { onDelete: "set null" }),
	raw: text(),
	created_at: text("created_at").notNull(),
},
(table) => [
	uniqueIndex("idx_slack_message_channel_ts").on(table.channel, table.ts),
	index("idx_slack_message_ts").on(table.ts),
]);

export const slackFtsData = sqliteTable("slack_fts_data", {
	id: integer().primaryKey(),
	block: blob(),
});

export const slackFtsIdx = sqliteTable("slack_fts_idx", {
	segid: numeric().notNull(),
	term: numeric().notNull(),
	pgno: numeric(),
},
(table) => [
	primaryKey({ columns: [table.segid, table.term], name: "slack_fts_idx_segid_term_pk"})
]);

export const slackFtsContent = sqliteTable("slack_fts_content", {
	id: integer().primaryKey(),
	c0: numeric(),
	c1: numeric(),
});

export const slackFtsDocsize = sqliteTable("slack_fts_docsize", {
	id: integer().primaryKey(),
	sz: blob(),
});

export const slackFtsConfig = sqliteTable("slack_fts_config", {
	k: numeric().primaryKey().notNull(),
	v: numeric(),
});

export const slackFts = sqliteTable("slack_fts", {
	messageId: numeric("message_id"),
	text: numeric(),
	slackFts: numeric("slack_fts"),
	rank: numeric(),
});






export const secret = sqliteTable("secret", {
	name: text().primaryKey(),
	ciphertext: text().notNull(),
	iv: text().notNull(),
	auth_tag: text("auth_tag").notNull(),
	created_at: text("created_at").notNull(),
	updated_at: text("updated_at").notNull(),
});






export const projectSecret = sqliteTable("project_secret", {
	project_id: text("project_id").notNull().references(() => project.id),
	name: text().notNull(),
	version: integer().notNull(),
	ciphertext: text().notNull(),
	iv: text().notNull(),
	auth_tag: text("auth_tag").notNull(),
	created_by: text("created_by").notNull(),
	created_at: text("created_at").notNull(),
	retired_at: text("retired_at"),
},
(table) => [
	primaryKey({ columns: [table.project_id, table.name, table.version], name: "project_secret_project_id_name_version_pk" }),
]);







export const whatsappMessage = sqliteTable("whatsapp_message", {
	id: text().notNull(),
	chat_jid: text("chat_jid").notNull(),
	chat_name: text("chat_name"),
	sender_jid: text("sender_jid"),
	content: text(),
	ts: text().notNull(),
	is_from_me: integer("is_from_me"),
	media_type: text("media_type"),
	quoted_message_id: text("quoted_message_id"),
	person_id: integer("person_id").references(() => person.id, { onDelete: "set null" }),
	raw: text(),
	transcript: text("transcript"),
	created_at: text("created_at").notNull(),



	status: text("status"),



	media_desc: text("media_desc"),
},
(table) => [
	uniqueIndex("idx_whatsapp_message_chat_id").on(table.chat_jid, table.id),
	index("idx_whatsapp_message_ts").on(table.ts),
]);

export const whatsappFtsData = sqliteTable("whatsapp_fts_data", {
	id: integer().primaryKey(),
	block: blob(),
});

export const whatsappFtsIdx = sqliteTable("whatsapp_fts_idx", {
	segid: numeric().notNull(),
	term: numeric().notNull(),
	pgno: numeric(),
},
(table) => [
	primaryKey({ columns: [table.segid, table.term], name: "whatsapp_fts_idx_segid_term_pk"})
]);

export const whatsappFtsContent = sqliteTable("whatsapp_fts_content", {
	id: integer().primaryKey(),
	c0: numeric(),
	c1: numeric(),
});

export const whatsappFtsDocsize = sqliteTable("whatsapp_fts_docsize", {
	id: integer().primaryKey(),
	sz: blob(),
});

export const whatsappFtsConfig = sqliteTable("whatsapp_fts_config", {
	k: numeric().primaryKey().notNull(),
	v: numeric(),
});

export const whatsappFts = sqliteTable("whatsapp_fts", {
	messageId: numeric("message_id"),
	content: numeric(),
	whatsappFts: numeric("whatsapp_fts"),
	rank: numeric(),
});






export const whatsappChatPref = sqliteTable("whatsapp_chat_pref", {
	chat_jid: text("chat_jid").primaryKey(),
	hidden: integer().notNull().default(0),
	ai_disabled: integer("ai_disabled").notNull().default(0),
	updated_at: text("updated_at").notNull(),


	favorite: integer("favorite").notNull().default(0),
});









export const jobRun = sqliteTable("job_run", {
	job: text().primaryKey(),
	first_attempt_at: text("first_attempt_at").notNull(),
	last_attempt_at: text("last_attempt_at").notNull(),
	last_success_at: text("last_success_at"),
	last_failure_at: text("last_failure_at"),
	last_error: text("last_error"),
	consecutive_failures: integer("consecutive_failures").notNull().default(0),
	updated_at: text("updated_at").notNull(),



	consecutive_interruptions: integer("consecutive_interruptions").notNull().default(0),
});







export const deploy = sqliteTable("deploy", {
	target: text().primaryKey(),
	host: text().notNull(),
	unit: text().notNull(),
	sha: text().notNull(),
	at: text().notNull(),
	result: text().notNull(),
});






export const deploySmoke = sqliteTable("deploy_smoke", {
	target: text().notNull(),
	sha: text().notNull(),
	result: text().notNull(),
	failed_step: text("failed_step"),
	report: text(),
	at: text().notNull(),
}, (table) => [
	primaryKey({ columns: [table.target, table.sha], name: "deploy_smoke_target_sha_pk" }),
]);










export const credentialCheck = sqliteTable("credential_check", {
	name: text().primaryKey(),
	checked_at: text("checked_at").notNull(),
	ok: integer().notNull(),
	detail: text(),
});







function archiveOf(source: AnySQLiteTable) {
	const columns: Record<string, SQLiteColumnBuilderBase> = {};
	for (const [key, column] of Object.entries(getTableColumns(source))) {
		if (column.generated) continue;
		const type = column.getSQLType();
		columns[key] = type === "integer" ? integer(column.name) : type === "numeric" ? numeric(column.name) : type === "blob" ? blob(column.name) : text(column.name);
	}
	return sqliteTable(`archive_${getTableName(source)}`, { ...columns, archived_at: text("archived_at").notNull() });
}

export const archiveProject = archiveOf(project);
export const archiveItem = archiveOf(item);
export const archiveTaskDetail = archiveOf(taskDetail);
export const archiveLinearRef = archiveOf(linearRef);
export const archiveRoadmapDetail = archiveOf(roadmapDetail);
export const archiveDecisionDetail = archiveOf(decisionDetail);
export const archivePlanningDetail = archiveOf(planningDetail);
export const archiveLearningDetail = archiveOf(learningDetail);
export const archiveItemRef = archiveOf(itemRef);
export const archiveItemTag = archiveOf(itemTag);
export const archiveItemLink = archiveOf(itemLink);
export const archiveEvent = archiveOf(event);
export const archiveRefCounter = archiveOf(refCounter);
export const archiveSpinoff = archiveOf(spinoff);
export const archiveSpinoffTrial = archiveOf(spinoff_trial);
export const archiveSpinoffTrialPair = archiveOf(spinoff_trial_pair);
export const archiveAgent = archiveOf(agent);
export const archiveLease = archiveOf(lease);
export const archiveTournament = archiveOf(tournament);
export const archiveTournamentCandidate = archiveOf(tournamentCandidate);
export const archiveTournamentMatch = archiveOf(tournamentMatch);
export const archiveTournamentCall = archiveOf(tournamentCall);
export const archivePrComment = archiveOf(prComment);
export const archiveCiMainNotice = archiveOf(ciMainNotice);
export const archiveDeploy = archiveOf(deploy);
export const archiveTeam = archiveOf(team);
export const archiveTeamHandoff = archiveOf(teamHandoff);
export const archiveRoleRun = archiveOf(roleRun);
export const archiveRoleMessage = archiveOf(roleMessage);
export const archiveRoleStep = archiveOf(roleStep);
export const archiveScheduledJob = archiveOf(scheduledJob);
export const archiveScheduledJobRun = archiveOf(scheduledJobRun);


export const scopeClaim = sqliteTable("scope_claim", {
	row_id: integer("row_id").primaryKey(),
	project_id: text("project_id").notNull(),
	generation: text().notNull(),
	base_sha: text("base_sha"),
	snapshot: text(),
});

export const signinPerson = sqliteTable("signin_person", {
	id: integer().primaryKey({ autoIncrement: true }),
	google_sub: text().notNull().unique(),
	email: text().notNull(),
	name: text().notNull(),
	hd: text().notNull(),
	created_at: text().notNull(),
	last_signin_at: text().notNull(),
}, (t) => [index("signin_person_email").on(t.email)]);


export const signinIdentity = sqliteTable("signin_identity", {
	issuer: text().notNull(),
	subject: text().notNull(),
	person_id: integer().notNull().references(() => signinPerson.id, { onDelete: "restrict", onUpdate: "restrict" }),
	verified_email: text().notNull(),
	verified_at: text().notNull(),
	revoked_at: text(),
}, (t) => [
	primaryKey({ columns: [t.issuer, t.subject] }),
	index("signin_identity_person").on(t.person_id),
	check("signin_identity_issuer", sql`trim(${t.issuer}) <> '' AND ${t.issuer} <> 'accounts.google.com'`),
	check("signin_identity_subject", sql`trim(${t.subject}) <> '' AND ${t.subject} <> 'jasper-smoke'`),
	check("signin_identity_email", sql`trim(${t.verified_email}) <> ''`),

	check("signin_identity_text", sql.join(
		[t.issuer, t.subject, t.verified_email, t.verified_at, t.revoked_at].map(column =>
			sql`(${column} IS NULL OR (typeof(${column}) = 'text' AND instr(${column}, char(0)) = 0))`),
		sql` AND `,
	)),
]);


export const organization = sqliteTable("organization", {
	key: text().primaryKey(),
	display_name: text().notNull(),
}, (t) => [
	check("organization_fields", sql`trim(${t.key}) <> '' AND trim(${t.display_name}) <> ''`),
	check("organization_text", sql.join(
		[t.key, t.display_name].map(column =>
			sql`(${column} IS NULL OR (typeof(${column}) = 'text' AND instr(${column}, char(0)) = 0))`),
		sql` AND `,
	)),
]);



export const workIdentity = sqliteTable("work_identity", {
	issuer: text().notNull(),
	subject: text().notNull(),
	person_id: integer().notNull().references(() => signinPerson.id),
	work_verified_at: text().notNull(),
	disabled_at: text(),
}, (t) => [
	primaryKey({ columns: [t.issuer, t.subject] }),
	foreignKey({ columns: [t.issuer, t.subject], foreignColumns: [signinIdentity.issuer, signinIdentity.subject], name: "work_reservation" }),
	check("work_google", sql`${t.issuer} = 'https://accounts.google.com'`),
	check("work_verification", sql`trim(${t.work_verified_at}) <> '' AND trim(${t.disabled_at}) <> ''`),
	check("work_identity_text", sql.join(
		[t.issuer, t.subject, t.work_verified_at, t.disabled_at].map(column =>
			sql`(${column} IS NULL OR (typeof(${column}) = 'text' AND instr(${column}, char(0)) = 0))`),
		sql` AND `,
	)),
]);




export const organizationMembership = sqliteTable("organization_membership", {
	id: text().primaryKey(),
	organization_key: text().notNull().references(() => organization.key),
	person_id: integer().notNull().references(() => signinPerson.id),
	issuer: text().notNull(),
	subject: text().notNull(),
	created_at: text().notNull(),
	removed_at: text(),
}, (t) => [
	foreignKey({ columns: [t.issuer, t.subject], foreignColumns: [workIdentity.issuer, workIdentity.subject], name: "membership_work" }),
	uniqueIndex("membership_active").on(t.organization_key, t.person_id).where(sql`${t.removed_at} IS NULL`),
	check("membership_fields", sql`trim(${t.id}) <> '' AND trim(${t.created_at}) <> '' AND trim(${t.removed_at}) <> ''`),
	check("organization_membership_text", sql.join(
		[t.id, t.organization_key, t.issuer, t.subject, t.created_at, t.removed_at].map(column =>
			sql`(${column} IS NULL OR (typeof(${column}) = 'text' AND instr(${column}, char(0)) = 0))`),
		sql` AND `,
	)),
]);

export const cliApproval = sqliteTable("cli_approval", {
 device_hash: text().primaryKey(),
 code_hash: text().notNull().unique(),
 expires_at: text().notNull(),
 person_id: integer().references(() => signinPerson.id, { onDelete: "cascade" }),
});

export const signinSession = sqliteTable("signin_session", {
 kind: text().notNull().default("web"),
	token_sha256: text().primaryKey(),
	person_id: integer().notNull().references(() => signinPerson.id, { onDelete: "cascade" }),
	created_at: text().notNull(),
	expires_at: text().notNull(),
});

export const jasperLink = sqliteTable("jasper_link", {
	id: text().primaryKey(),
	kind: text().notNull(),
	target: text().notNull(),
	mail_id: integer().unique(),
	created_at: text().notNull(),
});

export const initiative = sqliteTable("initiative", {
  key: text().primaryKey(),
  seq: integer().notNull(),
  workspace: text().$type<"live" | "test">().notNull().default("live"),
  smoke_run_id: text(),
  title: text().notNull(),
  business: text().notNull(),
  created_at: text().notNull(),
}, (t) => [uniqueIndex("initiative_workspace_seq").on(t.workspace, t.seq)]);

export const initiativeRelease = sqliteTable("initiative_release", {
  id: text().primaryKey(),
  initiative_key: text().notNull().references(() => initiative.key),
  seq: integer().notNull(),
  stage: integer().notNull(),
  state: text().$type<"active" | "paused" | "closed">().notNull(),
  close_reason: text(),
  opened_at: text().notNull(),
  stage_entered_at: text().notNull(),
  closed_at: text(),
}, (t) => [uniqueIndex("initiative_release_seq").on(t.initiative_key, t.seq)]);

export const releaseIntake = sqliteTable("release_intake", {
  release_id: text().primaryKey().references(() => initiativeRelease.id),
  problem: text().notNull(),
  who_today: text().notNull(),
  volume: text().notNull(),
  time_per_item: text(),
  success: text().notNull(),
  safe_example: text().notNull(),
  requested_by: text().notNull(),
  revision: integer().notNull().default(1),
  updated_by: text().notNull(),
  updated_at: text().notNull(),
});




export const discoveryDecision = sqliteTable("discovery_decision", {
	release_id: text().notNull().references(() => releaseIntake.release_id),
	version: integer().notNull(),
	request_revision: integer().notNull(),
	person_id: integer().notNull().references(() => signinPerson.id),
	recorded_at: text().notNull(),
	scope: text().notNull(),
	answer: text({ enum: ["no", "yes", "unsure", "withdrawn"] }).notNull(),
	reason: text(),
	information: text(),
	purpose: text(),
	selected_ids: text(),
}, (t) => [
	primaryKey({ columns: [t.release_id, t.version] }),
	check("discovery_versions", sql`typeof(${t.version}) = 'integer' AND typeof(${t.request_revision}) = 'integer'
		AND ${t.version} BETWEEN 1 AND 2147483647 AND ${t.request_revision} BETWEEN 1 AND 2147483647`),
	check("discovery_shape", sql`
		(${t.answer} = 'yes' AND ${t.reason} IS NULL AND ${t.information} IS NOT NULL
			AND ${t.purpose} IS NOT NULL AND ${t.selected_ids} IS NOT NULL)
		OR (${t.answer} IN ('no', 'unsure', 'withdrawn') AND ${t.reason} IS NOT NULL
			AND ${t.information} IS NULL AND ${t.purpose} IS NULL AND ${t.selected_ids} IS NULL)`),
	check("discovery_text", sql.join(
		[t.release_id, t.recorded_at, t.scope, t.reason, t.information, t.purpose, t.selected_ids].map(column =>
			sql`(${column} IS NULL OR (typeof(${column}) = 'text' AND instr(${column}, char(0)) = 0
				AND trim(${column}, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)) <> ''))`),
		sql` AND `,
	)),
]);

export const staffRole = sqliteTable("staff_role", {
  id: integer().primaryKey({ autoIncrement: true }),
  email: text().notNull(),
  role: text().notNull(),
  set_by: text().notNull(),
  set_at: text().notNull(),
  ended_at: text(),
  ended_by: text(),
}, (t) => [index("staff_role_email").on(t.email)]);

export const projectRole = sqliteTable("project_role", {
  id: integer().primaryKey({ autoIncrement: true }),
  initiative_key: text().notNull().references(() => initiative.key),
  role: text().notNull(),
  email: text().notNull(),
  assigned_by: text().notNull(),
  assigned_at: text().notNull(),
  ended_at: text(),
  ended_by: text(),
}, (t) => [uniqueIndex("project_role_active").on(t.initiative_key, t.role).where(sql`${t.ended_at} is null`)]);

export const projectSolo = sqliteTable("project_solo", {
  id: text().primaryKey(),
  initiative_key: text().notNull().references(() => initiative.key),
  person: text().notNull(),
  enabled_by: text().notNull(),
  enabled_at: text().notNull(),
  reason: text().notNull(),
  ended_at: text(),
  ended_by: text(),
  end_reason: text(),
}, (t) => [uniqueIndex("project_solo_active").on(t.initiative_key).where(sql`${t.ended_at} is null`)]);

export const staffGrant = sqliteTable("staff_grant", {
  id: integer().primaryKey({ autoIncrement: true }),
  kind: text().notNull(),
  grantee: text().notNull(),
  release_id: text().references(() => initiativeRelease.id),
  role: text(),
  decisions: text(),
  holder: text(),
  holder_role_id: integer().references(() => projectRole.id),
  absence_reason: text(),
  appointed_by: text().notNull(),
  appointed_at: text().notNull(),
  ends_at: text(),
  revoked_at: text(),
  revoked_by: text(),
  revoke_reason: text(),
}, (t) => [index("staff_grant_grantee").on(t.grantee)]);

export const popiaItem = sqliteTable("popia_item", {
	initiative: text().notNull(),
	release: text().notNull(),
	pop_id: text().notNull(),
	discovery: integer().notNull().default(0),
	applicable: integer(),
	evidence: text().notNull().default("[]"),
	reason: text(),
	recorded_by: text(),
	recorded_at: text(),
	decision: text(),
	exception: integer().notNull().default(0),
	exception_evidence: text().notNull().default("[]"),
	decided_by: text(),
	decided_role: text(),
	decided_at: text(),
	reopened_reason: text(),
	revision: integer().notNull().default(1),
}, (t) => [uniqueIndex("popia_release_item").on(t.initiative, t.release, t.pop_id)]);

export const packRevision = sqliteTable("pack_revision", {
	id: text().primaryKey(),
	release_id: text().notNull(),
	key: text().notNull(),
	revision: integer().notNull(),
	record: text().notNull(),
	author: text().notNull(),
	at: text().notNull(),
}, (t) => [uniqueIndex("pack_release_revision").on(t.release_id, t.key, t.revision)]);

export const packReview = sqliteTable("pack_review", {
	revision_id: text().primaryKey().references(() => packRevision.id),
	checked_by: text().notNull(),
	at: text().notNull(),
	solo: integer().notNull().default(0),
});

export const scopingRecord = sqliteTable("scoping_record", {
	release_id: text().notNull().references(() => initiativeRelease.id),
	kind: text().$type<"fallback" | "incident" | "condition" | "cost" | "product_privacy" | "evidence">().notNull(),
	key: text().notNull(),
	revision: integer().notNull(),
	record: text().notNull(),
	recorded_by: text().notNull(),
	recorded_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.kind, t.key, t.revision] })]);

export const evidenceConfirmation = sqliteTable("evidence_confirmation", {
	release_id: text().notNull().references(() => initiativeRelease.id),
	evidence: text().notNull(),
	seq: integer().notNull(),

	against: text().notNull(),
	confirmed_by: text().notNull(),
	confirmed_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.evidence, t.seq] })]);

export const checkDeadline = sqliteTable("check_deadline", {
	release_id: text().notNull().references(() => initiativeRelease.id),
	area: text().$type<"intake" | "scoping">().notNull(),
	check_id: text().notNull(),
	revision: integer().notNull(),

	due_on: text(),
	person_id: integer().notNull().references(() => signinPerson.id),
	recorded_at: text().notNull(),
}, (t) => [primaryKey({ name: "check_deadline_pk", columns: [t.release_id, t.area, t.check_id, t.revision] })]);

export const popiaHistory = sqliteTable("popia_history", {
	initiative: text().notNull(),
	release: text().notNull(),
	pop_id: text().notNull(),
	action: text().notNull(),
	actor: text().notNull(),
	actor_role: text().notNull(),
	at: text().notNull(),
	payload: text().notNull(),
});

export const incident = sqliteTable("incident", {
	ref: text().primaryKey(),
	received_at: text().notNull(),
	source: text({ enum: ["staff", "operator_alert"] }).notNull(),
	raised_by: text().notNull(),
	alert_key: text(),
	detail_state: text({ enum: ["none", "pending", "saved", "refused", "held", "check_failed"] }).notNull(),
	detail_hold_id: text(),
});

export const incidentDetail = sqliteTable("incident_detail", {
	ref: text().primaryKey().references(() => incident.ref, { onDelete: "cascade" }),
	body: text().notNull(),
	saved_at: text().notNull(),
});

export const needsYou = sqliteTable("needs_you", {
	id: integer().primaryKey({ autoIncrement: true }),
	person_email: text().notNull(),
	kind: text().notNull(),
	ref: text().notNull(),
	created_at: text().notNull(),
	done_at: text(),
}, (t) => [uniqueIndex("needs_you_person_kind_ref").on(t.person_email, t.kind, t.ref)]);

export const mailOutbox = sqliteTable("mail_outbox", {
	id: integer().primaryKey({ autoIncrement: true }),
	kind: text().notNull(),
	ref: text().notNull(),
	to_email: text().notNull(),
	created_at: text().notNull(),
	claimed_at: text(),
	claim_token: text(),
	sent_at: text(),
	attempts: integer().notNull().default(0),
	last_error: text(),
});

export const heldInput = sqliteTable("held_input", {
  id: text("id").primaryKey(),
  target: text("target").notNull(),
  body: text("body"),
  kind: text("kind").notNull(),
  state: text("state").notNull(),
  held_by: text("held_by").notNull(),
  held_at: text("held_at").notNull(),
  expires_at: text("expires_at").notNull(),
  decided_by: text("decided_by"),
  decided_at: text("decided_at"),
}, (table) => [index("idx_held_input_expiry").on(table.state, table.expires_at)]);

export const packageSnapshot = sqliteTable("package_snapshot", {
	id: text().primaryKey(),
	release_id: text().notNull().references(() => initiativeRelease.id),
	n: integer().notNull(),
	doc_item_id: text().notNull(),
	doc_version: integer().notNull(),
	frozen_by: text().notNull(),
	person_id: integer().notNull().references(() => signinPerson.id),
	frozen_at: text().notNull(),
}, (t) => [uniqueIndex("package_snapshot_release_n").on(t.release_id, t.n)]);

export const snapshotItem = sqliteTable("snapshot_item", {
	snapshot_id: text().notNull().references(() => packageSnapshot.id),
	source: text({ enum: ["planning", "popia", "check", "record"] }).notNull(),
	key: text().notNull(),
	item_id: text(),
	revision: integer().notNull(),
	content: text().notNull(),
}, (t) => [primaryKey({ columns: [t.snapshot_id, t.source, t.key], name: "snapshot_item_snapshot_id_source_key_pk" })]);

export const snapshotSignature = sqliteTable("snapshot_signature", {
	snapshot_id: text().notNull().references(() => packageSnapshot.id),
	decision: text({ enum: ["plan_signed", "sign_pack_v2"] }).notNull(),
	person_id: integer().notNull().references(() => signinPerson.id),
	signed_at: text().notNull(),
	key_id: text().notNull(),
	record_version: text().notNull(),
	hmac: text().notNull(),
}, (t) => [primaryKey({ columns: [t.snapshot_id, t.decision], name: "snapshot_signature_snapshot_id_decision_pk" })]);

export const steeringDecision = sqliteTable("steering_decision", {
	id: text().primaryKey(),
	release_id: text().notNull().references(() => initiativeRelease.id),
	n: integer().notNull(),
	move: text({ enum: ["start", "wait", "ceo"] }).notNull(),
	from_state: text().notNull(),
	to_state: text().notNull(),
	decided_on: text().notNull(),
	next_review_on: text(),
	deadline: text(),
	decided_by: text().notNull(),
	person_id: integer().notNull().references(() => signinPerson.id),
	decided_at: text().notNull(),
}, (t) => [uniqueIndex("steering_decision_release_n").on(t.release_id, t.n)]);

export const measureRevision = sqliteTable("measure_revision", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  revision: integer().notNull(),
  definition: text().notNull(),
  recorded_by: integer().notNull().references(() => signinPerson.id),
  recorded_at: text().notNull(),
}, (t) => [uniqueIndex("measure_version").on(t.release_id, t.revision)]);

export const measureSignature = sqliteTable("measure_signature", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  revision: integer().notNull(),
  assignment_id: integer().notNull().references(() => projectRole.id),
  staff_id: integer().references(() => staffRole.id),
  person_id: integer().notNull().references(() => signinPerson.id),
  signed_at: text().notNull(),
}, (t) => [index("measure_signatures").on(t.release_id, t.revision)]);

export const overlapCheck = sqliteTable("overlap_check", {
  id: integer().primaryKey({ autoIncrement: true }),
  release_id: text().notNull().references(() => initiativeRelease.id),
  stage: text().$type<"intake" | "scoping" | "change">().notNull(),
  reason: text(),
  checked_on: text().notNull(),
  due_on: text().notNull(),
  recorded_by: text().notNull(),
}, (t) => [index("idx_overlap_release").on(t.release_id, t.checked_on)]);

export const overlapMatch = sqliteTable("overlap_match", {
  id: integer().primaryKey({ autoIncrement: true }),
  check_id: integer().notNull().references(() => overlapCheck.id),
  kind: text().$type<"capability" | "project">().notNull(),
  target: text().notNull(),
  note: text().notNull(),
  recorded_by: text().notNull(),
  recorded_on: text().notNull(),
  decision: text().$type<"same" | "different">(),
  decided_by: text(),
  decided_on: text(),
}, (t) => [uniqueIndex("idx_overlap_target").on(t.check_id, t.kind, t.target)]);

export const intakeBudget = sqliteTable("intake_budget", {
  release_id: text().primaryKey().references(() => releaseIntake.release_id),
  value: text().notNull(),
  recorded_by: text().notNull(),
  recorded_at: text().notNull(),
});

export const intakeDecision = sqliteTable("intake_decision", {
  release_id: text().notNull().references(() => releaseIntake.release_id),
  revision: integer().notNull(),
  outcome: text().$type<"start_discovery" | "send_back" | "reject">().notNull(),
  reason: text(),
  signed_by: text().notNull(),
  signed_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.revision] })]);

export const processRevision = sqliteTable("process_revision", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  revision: integer().notNull(),
  shared_revision: integer().notNull(),
  evidence: text().notNull(),
  recorded_by: text().notNull(),
  recorded_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.revision] })]);

export const processValidation = sqliteTable("process_validation", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  revision: integer().notNull(),
  owner: text().$type<"process" | "data">().notNull(),
  signed_by: text().notNull(),
  signed_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.revision, t.owner] })]);

export const staffRecord = sqliteTable("staff_record", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  rule: text().$type<"SR-1" | "SR-4">().notNull(),
  revision: integer().notNull(),
  evidence: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.rule] })]);

export const baselineRevision = sqliteTable("baseline_revision", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  revision: integer().notNull(),
  evidence: text().notNull(),
  recorded_by: text().notNull(),
  recorded_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.revision] })]);

export const baselineSignature = sqliteTable("baseline_signature", {
  release_id: text().notNull().references(() => initiativeRelease.id),
  revision: integer().notNull(),
  role: text().$type<"pm" | "business_owner">().notNull(),
  process_revision: integer().notNull(),
  map_revision: integer().notNull(),
  staff_revision: integer().notNull(),
  signed_by: text().notNull(),
  signed_at: text().notNull(),
}, (t) => [primaryKey({ columns: [t.release_id, t.revision, t.role] })]);

export const architectActivity = sqliteTable("architect_activity", {
	team: text().primaryKey().references(() => team.name, { onDelete: "cascade" }),
	hold_start: text("hold_start"),
	hold_end: text("hold_end"),
	restart_locked: integer("restart_locked").notNull().default(0),
	revision: integer().notNull().default(0),
	idle_revision: integer("idle_revision"),
});

export const architectException = sqliteTable("architect_exception", {
	team: text().notNull().references(() => architectActivity.team, { onDelete: "cascade" }),
	project_id: text("project_id").notNull().references(() => project.id, { onDelete: "cascade" }),
	item_id: text("item_id").references(() => item.id, { onDelete: "cascade" }),
}, table => [
	uniqueIndex("architect_project_exception").on(table.team, table.project_id).where(sql`${table.item_id} is null`),
	uniqueIndex("architect_item_exception").on(table.team, table.project_id, table.item_id),
]);

export const architectEvent = sqliteTable("architect_event", {
	team: text().notNull().references(() => architectActivity.team, { onDelete: "cascade" }),
	source: text().notNull(),
	transition: text().notNull(),
}, table => [
	primaryKey({ columns: [table.team, table.source, table.transition] }),
]);


export const pendingDependencyRelease = sqliteTable("pending_dependency_release", {
	team: text().notNull().references(() => team.name, { onDelete: "cascade" }),
	target: text().notNull().references(() => item.id, { onDelete: "cascade" }),
	source: text().notNull().references(() => item.id, { onDelete: "cascade" }),
	project: text().notNull(),
	source_project: text(),
	source_team: text(),
	close_occurrence: text().notNull(),
	queue_at: text().notNull(),
}, table => [
	primaryKey({ columns: [table.team, table.target] }),
	index("pending_release_queue").on(table.team, table.queue_at, table.target),
	index("pending_release_source").on(table.source),
]);
