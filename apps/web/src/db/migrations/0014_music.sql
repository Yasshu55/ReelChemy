ALTER TABLE "project_assets" DROP CONSTRAINT "project_assets_type_check";--> statement-breakpoint
ALTER TABLE "project_assets" ADD COLUMN "rights_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_rights_check" CHECK ("project_assets"."content_type" not like 'audio/%' or "project_assets"."rights_confirmed_at" is not null);--> statement-breakpoint
ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_type_check" CHECK ("project_assets"."content_type" in ('image/png', 'image/jpeg', 'video/mp4', 'audio/mpeg', 'audio/mp4', 'audio/wav'));--> statement-breakpoint
-- As before, and also notes when the user confirmed the right to use a piece of
-- music. Music has a limit of its own. The default lets a server that still
-- runs the version before this one add pictures.
DROP FUNCTION create_asset(uuid, uuid, uuid, uuid, text, text, text, integer, integer);
--> statement-breakpoint
CREATE FUNCTION create_asset(
  p_id uuid,
  p_user uuid,
  p_project uuid,
  p_request uuid,
  p_description text,
  p_content_type text,
  p_raw_key text,
  p_bytes integer,
  p_limit integer,
  p_rights_confirmed boolean DEFAULT false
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
             AND a.origin = 'upload'
             AND (a.content_type LIKE 'audio/%') = (p_content_type LIKE 'audio/%')) >= p_limit THEN
    RETURN 'full';
  END IF;

  INSERT INTO project_assets
      (id, project_id, user_id, request_id, description, content_type, raw_key,
       expected_bytes, rights_confirmed_at)
    VALUES
      (p_id, p_project, p_user, p_request, p_description, p_content_type,
       p_raw_key, p_bytes, CASE WHEN p_rights_confirmed THEN now() END);
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- As before, and also finds the music.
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
    WHERE v.id = v_head AND (
      v.edl_json #>> '{music,assetId}' = p_asset::text
      OR jsonb_path_exists(
        v.edl_json,
        '$.scenes[*].elements[*].** ? (@.assetId == $id)',
        jsonb_build_object('id', p_asset::text)));
  IF FOUND THEN
    RETURN 'in_use';
  END IF;
  UPDATE project_assets a SET hidden_at = now() WHERE a.id = p_asset;
  RETURN 'recorded';
END;
$$;
