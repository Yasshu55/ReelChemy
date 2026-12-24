CREATE TABLE "project_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"description" text NOT NULL,
	"content_type" text NOT NULL,
	"raw_key" text NOT NULL,
	"expected_bytes" integer NOT NULL,
	"raw_etag" text,
	"job_id" uuid,
	"deadline" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"normalized_key" text,
	"normalized_bytes" integer,
	"width" integer,
	"height" integer,
	"error_code" text,
	"hidden_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_assets_jobId_unique" UNIQUE("job_id"),
	CONSTRAINT "project_assets_projectId_requestId_unique" UNIQUE("project_id","request_id"),
	CONSTRAINT "project_assets_status_check" CHECK ("project_assets"."status" in ('uploading', 'processing', 'ready', 'failed')),
	CONSTRAINT "project_assets_type_check" CHECK ("project_assets"."content_type" in ('image/png', 'image/jpeg'))
);
--> statement-breakpoint
ALTER TABLE "edl_versions" DROP CONSTRAINT "edl_versions_source_check";--> statement-breakpoint
ALTER TABLE "pipeline_runs" DROP CONSTRAINT "pipeline_runs_stage_check";--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD COLUMN "prompt_version" text;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_owner_fk" FOREIGN KEY ("project_id","user_id") REFERENCES "public"."projects"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edl_versions" ADD CONSTRAINT "edl_versions_source_check" CHECK ("edl_versions"."source" in ('initial_auto', 'manual_ui', 'ai_prompt', 'ai_director'));--> statement-breakpoint
ALTER TABLE "pipeline_runs" ADD CONSTRAINT "pipeline_runs_stage_check" CHECK ("pipeline_runs"."stage" in ('ingest', 'ai_patch', 'render', 'ai_plan', 'asset'));--> statement-breakpoint
-- Pictures of a project, SPEC.md §6.6. Each function locks a row first, so
-- parallel requests see each other.

-- Adds a picture that is about to be uploaded.
-- Outcomes: recorded, duplicate (this request already made one), full (the
-- project shows as many as it may), missing (not a ready project of this user).
CREATE FUNCTION create_asset(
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
    WHERE p.id = p_project AND p.user_id = p_user AND p.status = 'ready'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  PERFORM 1 FROM project_assets a
    WHERE a.project_id = p_project AND a.request_id = p_request;
  IF FOUND THEN
    RETURN 'duplicate';
  ELSIF (SELECT count(*) FROM project_assets a
           WHERE a.project_id = p_project AND a.hidden_at IS NULL) >= p_limit THEN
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
-- Ends the processing of a picture. Without p_key it failed, and p_error_code
-- says why. Outcomes: recorded, duplicate (it has already ended), stale (a
-- newer attempt has replaced it, or it never existed).
CREATE FUNCTION finish_asset(
  p_job uuid,
  p_latency_ms integer,
  p_error_code text,
  p_key text,
  p_bytes integer,
  p_width integer,
  p_height integer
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
        error_code = CASE WHEN v_ok THEN NULL ELSE p_error_code END
    WHERE a.id = v_asset.id;
  INSERT INTO pipeline_runs
      (project_id, user_id, stage, attempt_id, provider, latency_ms,
       retry_count, error_code, status)
    VALUES
      (v_asset.project_id, v_asset.user_id, 'asset', p_job, 'ffmpeg',
       p_latency_ms, v_asset.attempts - 1,
       CASE WHEN v_ok THEN NULL ELSE p_error_code END,
       CASE WHEN v_ok THEN 'success' ELSE 'error' END);
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- Takes a picture out of the list. Saved edits can still draw it.
-- Outcomes: recorded, duplicate (already removed), in_use (the current edit
-- shows it), missing (not a picture of this user's project).
CREATE FUNCTION hide_asset(p_user uuid, p_project uuid, p_asset uuid)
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
      '$.scenes[*].elements[*].assetId ? (@ == $id)',
      jsonb_build_object('id', p_asset::text));
  IF FOUND THEN
    RETURN 'in_use';
  END IF;
  UPDATE project_assets a SET hidden_at = now() WHERE a.id = p_asset;
  RETURN 'recorded';
END;
$$;
