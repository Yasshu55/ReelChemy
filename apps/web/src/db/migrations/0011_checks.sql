ALTER TABLE "edit_runs" DROP CONSTRAINT "edit_runs_step_check";--> statement-breakpoint
ALTER TABLE "edit_runs" ADD COLUMN "checks" jsonb;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "checks" jsonb;--> statement-breakpoint
ALTER TABLE "edit_runs" ADD CONSTRAINT "edit_runs_step_check" CHECK ("edit_runs"."step" in ('waiting', 'pictures', 'storyboard', 'planning', 'clips', 'checking', 'saving', 'export', 'rendering', 'failed'));