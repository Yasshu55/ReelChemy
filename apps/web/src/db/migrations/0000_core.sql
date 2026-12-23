CREATE TABLE "auth_attempts" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"reason" text NOT NULL,
	"reference_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_ledger_referenceId_unique" UNIQUE("reference_id"),
	CONSTRAINT "credit_ledger_reason_check" CHECK ("credit_ledger"."reason" in ('signup_bonus', 'purchase', 'render_debit', 'render_refund'))
);
--> statement-breakpoint
CREATE TABLE "edl_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"parent_version_id" uuid,
	"request_id" uuid NOT NULL,
	"source" text NOT NULL,
	"prompt_text" text,
	"patch_json" jsonb,
	"edl_json" jsonb NOT NULL,
	"model_used" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "edl_versions_projectId_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "edl_versions_projectId_versionNumber_unique" UNIQUE("project_id","version_number"),
	CONSTRAINT "edl_versions_projectId_requestId_unique" UNIQUE("project_id","request_id"),
	CONSTRAINT "edl_versions_source_check" CHECK ("edl_versions"."source" in ('initial_auto', 'manual_ui', 'ai_prompt'))
);
--> statement-breakpoint
CREATE TABLE "pipeline_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"attempt_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"model" text,
	"latency_ms" integer NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"thinking_tokens" integer,
	"schema_valid_first_pass" boolean,
	"estimated_cost_usd" numeric(10, 6),
	"retry_count" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pipeline_runs_stage_attemptId_unique" UNIQUE("stage","attempt_id"),
	CONSTRAINT "pipeline_runs_stage_check" CHECK ("pipeline_runs"."stage" in ('ingest', 'ai_patch', 'render')),
	CONSTRAINT "pipeline_runs_status_check" CHECK ("pipeline_runs"."status" in ('success', 'error'))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"raw_video_key" text NOT NULL,
	"expected_bytes" bigint NOT NULL,
	"raw_duration_ms" integer,
	"raw_size_bytes" bigint,
	"raw_etag" text,
	"playback_key" text,
	"audio_key" text,
	"media_expires_at" timestamp with time zone,
	"ingest_job_id" uuid,
	"ingest_deadline" timestamp with time zone,
	"provider_job_id" text,
	"transcript_raw_json" jsonb,
	"normalized_transcript_json" jsonb,
	"silences_json" jsonb,
	"current_edl_version_id" uuid,
	"redo_ids" uuid[] DEFAULT '{}' NOT NULL,
	"stt_provider" text DEFAULT 'deepgram' NOT NULL,
	"stt_mode" text DEFAULT 'default' NOT NULL,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_ingestJobId_unique" UNIQUE("ingest_job_id"),
	CONSTRAINT "projects_id_userId_unique" UNIQUE("id","user_id"),
	CONSTRAINT "projects_status_check" CHECK ("projects"."status" in ('uploading', 'ingesting', 'ready', 'failed')),
	CONSTRAINT "projects_stt_provider_check" CHECK ("projects"."stt_provider" in ('deepgram', 'sarvam')),
	CONSTRAINT "projects_stt_mode_check" CHECK ("projects"."stt_mode" in ('default', 'transcribe', 'codemix', 'translit', 'verbatim'))
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"bucket" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "rate_limits_bucket_window_start_pk" PRIMARY KEY("bucket","window_start")
);
--> statement-breakpoint
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refresh_tokens_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "render_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"edl_version_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress_pct" integer DEFAULT 0 NOT NULL,
	"output_video_key" text,
	"output_size_bytes" bigint,
	"render_duration_ms" integer,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "render_jobs_projectId_requestId_unique" UNIQUE("project_id","request_id"),
	CONSTRAINT "render_jobs_status_check" CHECK ("render_jobs"."status" in ('queued', 'rendering', 'completed', 'failed')),
	CONSTRAINT "render_jobs_progress_check" CHECK ("render_jobs"."progress_pct" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"role" text DEFAULT 'user' NOT NULL,
	"password_hash" text,
	"google_sub" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_googleSub_unique" UNIQUE("google_sub")
);
--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edl_versions" ADD CONSTRAINT "edl_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edl_versions" ADD CONSTRAINT "edl_versions_parent_fk" FOREIGN KEY ("project_id","parent_version_id") REFERENCES "public"."edl_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_owner_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_head_fk" FOREIGN KEY ("id","current_edl_version_id") REFERENCES "public"."edl_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD CONSTRAINT "render_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD CONSTRAINT "render_jobs_owner_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD CONSTRAINT "render_jobs_version_fk" FOREIGN KEY ("project_id","edl_version_id") REFERENCES "public"."edl_versions"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_ledger_user_id_index" ON "credit_ledger" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "pipeline_runs_project_id_index" ON "pipeline_runs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "projects_user_id_index" ON "projects" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_user_id_index" ON "refresh_tokens" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "refresh_tokens_family_id_index" ON "refresh_tokens" USING btree ("family_id");