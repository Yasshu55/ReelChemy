CREATE TABLE "edit_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"model" text NOT NULL,
	"pace" text NOT NULL,
	"footage" boolean NOT NULL,
	"wish" text,
	"step" text DEFAULT 'waiting' NOT NULL,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"note" text,
	"error_code" text,
	"proposal_id" uuid,
	"render_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "edit_runs_projectId_unique" UNIQUE("project_id"),
	CONSTRAINT "edit_runs_mode_check" CHECK ("edit_runs"."mode" in ('full', 'captions')),
	CONSTRAINT "edit_runs_model_check" CHECK ("edit_runs"."model" in ('sonnet', 'opus')),
	CONSTRAINT "edit_runs_pace_check" CHECK ("edit_runs"."pace" in ('gentle', 'tight')),
	CONSTRAINT "edit_runs_step_check" CHECK ("edit_runs"."step" in ('waiting', 'pictures', 'planning', 'clips', 'saving', 'export', 'rendering', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "project_assets" DROP CONSTRAINT "project_assets_type_check";--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "origin" text DEFAULT 'upload' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "credit" text;--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "seen_json" jsonb;--> statement-breakpoint
ALTER TABLE "edit_runs" ADD CONSTRAINT "edit_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_runs" ADD CONSTRAINT "edit_runs_owner_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_origin_check" CHECK ("project_assets"."origin" in ('upload', 'stock'));--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_type_check" CHECK ("project_assets"."content_type" in ('image/png', 'image/jpeg', 'video/mp4'));--> statement-breakpoint
-- Pictures may now arrive before the video is ready, SPEC.md §6.6. Clips from
-- a library do not count toward the limit of the user.
CREATE OR REPLACE FUNCTION create_asset(
  p_id uuid,
  p_user uuid,
  p_project uuid,
  p_request uuid,
  p_description text,
  p_content_type text,
  p_raw_key text,
  p_bytes integer,
  p_limit integer
)
RETURNS text
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM projects p
    WHERE p.id = p_project AND p.user_id = p_user
      AND p.status IN ('uploading', 'ingesting', 'ready')
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  PERFORM 1 FROM project_assets a
    WHERE a.project_id = p_project AND a.request_id = p_request;
  IF FOUND THEN
    RETURN 'duplicate';
  ELSIF (SELECT count(*) FROM project_assets a
           WHERE a.project_id = p_project AND a.hidden_at IS NULL
             AND a.origin = 'upload') >= p_limit THEN
    RETURN 'full';
  END IF;

  INSERT INTO project_assets
      (id, project_id, user_id, request_id, description, content_type, raw_key,
       expected_bytes)
    VALUES
      (p_id, p_project, p_user, p_request, p_description, p_content_type,
       p_raw_key, p_bytes);
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- As before, and also stores the length of a clip.
DROP FUNCTION finish_asset(uuid, integer, text, text, integer, integer, integer);
--> statement-breakpoint
CREATE FUNCTION finish_asset(
  p_job uuid,
  p_latency_ms integer,
  p_error_code text,
  p_key text,
  p_bytes integer,
  p_width integer,
  p_height integer,
  p_duration_ms integer
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_asset project_assets%ROWTYPE;
  v_ok boolean := p_key IS NOT NULL;
BEGIN
  SELECT a.* INTO v_asset FROM project_assets a WHERE a.job_id = p_job FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  ELSIF v_asset.status <> 'processing' THEN
    RETURN 'duplicate';
  END IF;

  UPDATE project_assets a
    SET status = CASE WHEN v_ok THEN 'ready' ELSE 'failed' END,
        normalized_key = p_key,
        normalized_bytes = p_bytes,
        width = p_width,
        height = p_height,
        duration_ms = p_duration_ms,
        error_code = CASE WHEN v_ok THEN NULL ELSE p_error_code END
    WHERE a.id = v_asset.id;
  INSERT INTO pipeline_runs
      (project_id, user_id, stage, attempt_id, provider, latency_ms,
       retry_count, error_code, status)
    VALUES
      (v_asset.project_id, v_asset.user_id, 'asset', p_job, 'ffmpeg',
       p_latency_ms, greatest(v_asset.attempts - 1, 0),
       CASE WHEN v_ok THEN NULL ELSE p_error_code END,
       CASE WHEN v_ok THEN 'success' ELSE 'error' END);
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- As before, and also finds a picture inside a piece of evidence.
CREATE OR REPLACE FUNCTION hide_asset(p_user uuid, p_project uuid, p_asset uuid)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_head uuid;
  v_hidden timestamptz;
BEGIN
  SELECT p.current_edl_version_id INTO v_head FROM projects p
    WHERE p.id = p_project AND p.user_id = p_user
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  SELECT a.hidden_at INTO v_hidden FROM project_assets a
    WHERE a.id = p_asset AND a.project_id = p_project AND a.user_id = p_user
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  ELSIF v_hidden IS NOT NULL THEN
    RETURN 'duplicate';
  END IF;
  PERFORM 1 FROM edl_versions v
    WHERE v.id = v_head AND jsonb_path_exists(
      v.edl_json,
      '$.scenes[*].elements[*].** ? (@.assetId == $id)',
      jsonb_build_object('id', p_asset::text));
  IF FOUND THEN
    RETURN 'in_use';
  END IF;
  UPDATE project_assets a SET hidden_at = now() WHERE a.id = p_asset;
  RETURN 'recorded';
END;
$$;
