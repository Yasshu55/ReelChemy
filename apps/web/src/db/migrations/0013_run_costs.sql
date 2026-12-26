ALTER TABLE "pipeline_runs" DROP CONSTRAINT "pipeline_runs_stage_check";--> statement-breakpoint
ALTER TABLE "edit_runs" ADD COLUMN "tag" text;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "step" text;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "effort" text;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "uncached_input_tokens" integer;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "cache_write_tokens" integer;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "cache_write_hour_tokens" integer;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "cache_read_tokens" integer;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "images" integer;--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "reported_cost_usd" numeric(10, 6);--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_stage_check" CHECK ("pipeline_runs"."stage" in ('ingest', 'transcription', 'ai_patch', 'render', 'ai_plan', 'asset', 'stills'));