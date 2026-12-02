CREATE TABLE "archive_agent" (
	"id" text,
	"ticket" text,
	"worktree" text,
	"branch" text,
	"status" text,
	"started_at" text,
	"heartbeat_at" text,
	"ttl_s" integer,
	"note" text,
	"launcher" text,
	"session_id" text,
	"run" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_ci_main_notice" (
	"run_id" text,
	"repo" text,
	"workflow_id" text,
	"workflow" text,
	"conclusion" text,
	"sha" text,
	"run_url" text,
	"target" text,
	"told_at" text,
	"recovered_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_decision_detail" (
	"item_id" text,
	"context" text,
	"choice" text,
	"rationale" text,
	"alternatives" text,
	"decided_at" text,
	"doubt" text,
	"undo" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_deploy" (
	"target" text,
	"host" text,
	"unit" text,
	"sha" text,
	"at" text,
	"result" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_event" (
	"id" integer,
	"ts" text,
	"source" text,
	"type" text,
	"item_id" text,
	"actor" text,
	"cause" text,
	"payload" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_item" (
	"id" text,
	"type" text,
	"title" text,
	"body" text,
	"status" text,
	"project_id" text,
	"priority" integer,
	"today_rank" integer,
	"block_reason" text,
	"block_owner" text,
	"created_at" text,
	"updated_at" text,
	"closed_at" text,
	"triage" integer,
	"origin_repo" text,
	"ref" text,
	"queue_rank" integer,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_item_link" (
	"from_item" text,
	"to_item" text,
	"rel_type" text,
	"position" integer,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_item_ref" (
	"ref" text,
	"item_id" text,
	"created_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_item_tag" (
	"item_id" text,
	"tag_id" integer,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_learning_detail" (
	"item_id" text,
	"kind" text,
	"progress" text,
	"source" text,
	"why" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_lease" (
	"resource" text,
	"holder" text,
	"acquired_at" text,
	"ttl_s" integer,
	"heartbeat_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_linear_ref" (
	"item_id" text,
	"linear_id" text,
	"url" text,
	"cached_title" text,
	"cached_state" text,
	"cached_priority" integer,
	"last_synced_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_pr_comment" (
	"id" text,
	"pr" text,
	"repo" text,
	"author" text,
	"kind" text,
	"path" text,
	"state" text,
	"body" text,
	"after_ready" integer,
	"bot" integer,
	"created_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_project" (
	"id" text,
	"name" text,
	"kind" text,
	"git_remote" text,
	"created_at" text,
	"key" text,
	"icon" text,
	"display_name" text,
	"stage" text,
	"group_name" text,
	"status" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_ref_counter" (
	"key" text,
	"next_seq" integer,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_roadmap_detail" (
	"item_id" text,
	"target_date" text,
	"source_ref" text,
	"owner" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_role_message" (
	"id" integer,
	"team" text,
	"role" text,
	"from_actor" text,
	"kind" text,
	"ref" text,
	"body" text,
	"client_key" text,
	"created_at" text,
	"read_at" text,
	"read_by" text,
	"withdrawn_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_role_run" (
	"id" integer,
	"team" text,
	"role" text,
	"thread_id" text,
	"t3_host" text,
	"started_at" text,
	"last_activity_at" text,
	"item_count" integer,
	"context_tokens" integer,
	"ended_at" text,
	"end_reason" text,
	"successor_note" text,
	"note_at" text,
	"note_shown_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_scheduled_job" (
	"id" integer,
	"name" text,
	"enabled" integer,
	"schedule_kind" text,
	"schedule_expr" text,
	"target_kind" text,
	"team" text,
	"role" text,
	"prompt" text,
	"command" text,
	"cwd" text,
	"host" text,
	"respect_good_night" integer,
	"next_run_at" text,
	"last_run_at" text,
	"last_status" text,
	"last_error" text,
	"created_at" text,
	"updated_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_scheduled_job_run" (
	"id" integer,
	"job_id" integer,
	"started_at" text,
	"finished_at" text,
	"status" text,
	"host" text,
	"exit_code" integer,
	"output_tail" text,
	"role_message_id" integer,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_spinoff" (
	"id" integer,
	"ticket_ref" text,
	"repo" text,
	"branch" text,
	"worktree" text,
	"mode" text,
	"brief" text,
	"status" text,
	"error" text,
	"agent_id" text,
	"request_at" text,
	"launched_at" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_creation_tokens" integer,
	"cache_read_tokens" integer,
	"total_tokens" integer,
	"base_sha" text,
	"reported_at" text,
	"launcher" text,
	"launch_attempts" integer,
	"session_id" text,
	"engine" text,
	"t3_thread_id" text,
	"t3_run_id" text,
	"item_id" text,
	"tier" text,
	"model" text,
	"effort" text,
	"verdict" text,
	"verdict_reason" text,
	"gate_line" text,
	"trial_leg" text,
	"trial_model" text,
	"note_error" text,
	"complexity" integer,
	"phase" text,
	"model_ask" text,
	"dispatched_by" text,
	"dispatcher_thread_id" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_spinoff_trial" (
	"id" integer,
	"name" text,
	"tier" text,
	"target" integer,
	"a_model" text,
	"a_effort" text,
	"b_model" text,
	"b_effort" text,
	"a_price" text,
	"b_price" text,
	"active" integer,
	"started_at" text,
	"ended_at" text,
	"end_reason" text,
	"complexity_from" integer,
	"complexity_to" integer,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_spinoff_trial_pair" (
	"id" integer,
	"trial_id" integer,
	"ticket_ref" text,
	"repo" text,
	"row_a" integer,
	"row_b" integer,
	"label_a" text,
	"status" text,
	"seq" integer,
	"score_a" integer,
	"score_b" integer,
	"winner" text,
	"notes" text,
	"void_reason" text,
	"a_handoff_at" text,
	"b_handoff_at" text,
	"a_sendbacks" integer,
	"b_sendbacks" integer,
	"legs" text,
	"feedback" text,
	"fixes" text,
	"opened_at" text,
	"recorded_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_task_detail" (
	"item_id" text,
	"points" integer,
	"lifecycle_state" text,
	"assignee" text,
	"pr_url" text,
	"branch" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_project_group" (
	"name" text,
	"icon" text,
	"display_name" text,
	"created_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_team_handoff" (
	"id" integer,
	"team" text,
	"role" text,
	"old_thread_id" text,
	"body" text,
	"created_at" text,
	"consumed_at" text,
	"new_thread_id" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_tournament" (
	"id" integer,
	"subject" text,
	"repo" text,
	"ref" text,
	"criteria" text,
	"status" text,
	"picked" text,
	"picked_note" text,
	"picked_at" text,
	"created_at" text,
	"updated_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_tournament_call" (
	"id" integer,
	"match_id" integer,
	"persona" text,
	"model" text,
	"fallback" integer,
	"order_n" integer,
	"a" text,
	"b" text,
	"winner_key" text,
	"why" text,
	"changes" text,
	"scores" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_tournament_candidate" (
	"id" integer,
	"tournament_id" integer,
	"key" text,
	"label" text,
	"images" text,
	"revises" text,
	"created_at" text,
	"archived_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "archive_tournament_match" (
	"id" integer,
	"tournament_id" integer,
	"name" text,
	"round" text,
	"x" text,
	"y" text,
	"winner" text,
	"tally" text,
	"position" integer,
	"recorded_at" text,
	"archived_at" text NOT NULL
);
