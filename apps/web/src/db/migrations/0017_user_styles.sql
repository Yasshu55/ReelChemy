CREATE TABLE "user_styles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"status" text DEFAULT 'uploading' NOT NULL,
	"rights_confirmed_at" timestamp with time zone NOT NULL,
	"raw_key" text NOT NULL,
	"expected_bytes" integer NOT NULL,
	"raw_etag" text,
	"job_id" uuid,
	"deadline" timestamp with time zone,
	"measures_json" jsonb,
	"name" text,
	"style_json" jsonb,
	"guide" text,
	"beats_json" jsonb,
	"still_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_styles_jobId_unique" UNIQUE("job_id"),
	CONSTRAINT "user_styles_status_check" CHECK ("user_styles"."status" in ('uploading', 'processing', 'ready', 'failed')),
	CONSTRAINT "user_styles_ready_check" CHECK ("user_styles"."status" <> 'ready' or ("user_styles"."name" is not null and "user_styles"."style_json" is not null and "user_styles"."guide" is not null))
);
--> statement-breakpoint
ALTER TABLE "edit_runs" DROP CONSTRAINT "edit_runs_step_check";--> statement-breakpoint
ALTER TABLE "pipeline_runs" DROP CONSTRAINT "pipeline_runs_stage_check";--> statement-breakpoint
ALTER TABLE "edit_runs" ADD COLUMN "reference_style_id" uuid;--> statement-breakpoint
ALTER TABLE "user_styles" ADD CONSTRAINT "user_styles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_styles" ADD CONSTRAINT "user_styles_project_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_styles_user_id_index" ON "user_styles" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "edit_runs" ADD CONSTRAINT "edit_runs_reference_style_id_user_styles_id_fk" FOREIGN KEY ("reference_style_id") REFERENCES "public"."user_styles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_runs" ADD CONSTRAINT "edit_runs_step_check" CHECK ("edit_runs"."step" in ('waiting', 'style', 'pictures', 'storyboard', 'planning', 'clips', 'checking', 'saving', 'export', 'rendering', 'failed'));--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_stage_check" CHECK ("pipeline_runs"."stage" in ('ingest', 'transcription', 'ai_patch', 'render', 'ai_plan', 'asset', 'stills', 'keyframes', 'reference'));