CREATE TABLE "style_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"style_id" text NOT NULL,
	"rule" text NOT NULL,
	"captions" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "style_rules_userId_styleId_rule_unique" UNIQUE("user_id","style_id","rule")
);
--> statement-breakpoint
ALTER TABLE "edit_runs" DROP CONSTRAINT "edit_runs_model_check";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_stt_provider_check";--> statement-breakpoint
ALTER TABLE "style_rules" ADD CONSTRAINT "style_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_stt_provider_check" CHECK ("projects"."stt_provider" in ('deepgram', 'sarvam', 'whisper'));