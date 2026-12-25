CREATE TABLE "cutouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'processing' NOT NULL,
	"stretches" jsonb NOT NULL,
	"parts" jsonb,
	"output_key" text,
	"deadline" timestamp with time zone NOT NULL,
	"latency_ms" integer,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cutouts_status_check" CHECK ("cutouts"."status" in ('processing', 'ready', 'failed')),
	CONSTRAINT "cutouts_ready_check" CHECK (("cutouts"."status" = 'ready') = ("cutouts"."parts" is not null and "cutouts"."output_key" is not null))
);
--> statement-breakpoint
ALTER TABLE "cutouts" ADD CONSTRAINT "cutouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cutouts" ADD CONSTRAINT "cutouts_owner_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cutouts_running_unique" ON "cutouts" USING btree ("project_id") WHERE "cutouts"."status" = 'processing';--> statement-breakpoint
CREATE INDEX "cutouts_project_index" ON "cutouts" USING btree ("project_id");