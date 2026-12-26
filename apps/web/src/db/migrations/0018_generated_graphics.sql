ALTER TABLE "edit_runs" DROP CONSTRAINT "edit_runs_step_check";--> statement-breakpoint
ALTER TABLE "pipeline_runs" DROP CONSTRAINT "pipeline_runs_stage_check";--> statement-breakpoint
ALTER TABLE "project_assets" DROP CONSTRAINT "project_assets_type_check";--> statement-breakpoint
ALTER TABLE "project_assets" DROP CONSTRAINT "project_assets_origin_check";--> statement-breakpoint
ALTER TABLE "edit_runs" ADD CONSTRAINT "edit_runs_step_check" CHECK ("edit_runs"."step" in ('waiting', 'style', 'pictures', 'storyboard', 'planning', 'clips', 'graphics', 'checking', 'saving', 'export', 'rendering', 'failed'));--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_stage_check" CHECK ("pipeline_runs"."stage" in ('ingest', 'transcription', 'ai_patch', 'render', 'ai_plan', 'asset', 'stills', 'keyframes', 'reference', 'graphic'));--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_type_check" CHECK ("project_assets"."content_type" in ('image/png', 'image/jpeg', 'video/mp4', 'video/webm', 'audio/mpeg', 'audio/mp4', 'audio/wav'));--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_origin_check" CHECK ("project_assets"."origin" in ('upload', 'stock', 'generated'));