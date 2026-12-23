ALTER TABLE "projects" ADD COLUMN "history_request_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- Edits, undo and redo, SPEC.md §6.4. Both functions lock the project row
-- first, so of several changes made from one version only the first counts.
--
-- Outcomes: recorded, duplicate (this request was already handled), stale (the
-- project is no longer at the expected version), empty (nothing to undo or
-- redo), missing (not a ready project of this user).

-- Adds a version after the expected one and makes it current. Clears redo.
CREATE FUNCTION append_version(
  p_user uuid,
  p_project uuid,
  p_request uuid,
  p_expected uuid,
  p_source text,
  p_patch jsonb,
  p_edl jsonb,
  p_prompt text,
  p_model text
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_project projects%ROWTYPE;
  v_version uuid;
BEGIN
  SELECT p.* INTO v_project FROM projects p
    WHERE p.id = p_project AND p.user_id = p_user AND p.status = 'ready'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  PERFORM 1 FROM edl_versions v
    WHERE v.project_id = p_project AND v.request_id = p_request;
  IF FOUND THEN
    RETURN 'duplicate';
  ELSIF v_project.current_edl_version_id IS DISTINCT FROM p_expected THEN
    RETURN 'stale';
  END IF;

  INSERT INTO edl_versions
      (project_id, version_number, parent_version_id, request_id, source,
       prompt_text, patch_json, edl_json, model_used)
    VALUES
      (p_project,
       (SELECT max(v.version_number) + 1 FROM edl_versions v
          WHERE v.project_id = p_project),
       p_expected, p_request, p_source, p_prompt, p_patch, p_edl, p_model)
    RETURNING id INTO v_version;
  UPDATE projects p
    SET current_edl_version_id = v_version, redo_ids = '{}', updated_at = now()
    WHERE p.id = p_project;
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- Moves the current version to its parent (undo) or back (redo). Creates no
-- version. Remembers the last 50 requests, so a late repeat cannot move twice.
CREATE FUNCTION move_version(
  p_user uuid,
  p_project uuid,
  p_request uuid,
  p_expected uuid,
  p_direction text
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_project projects%ROWTYPE;
  v_target uuid;
  v_redo uuid[];
BEGIN
  SELECT p.* INTO v_project FROM projects p
    WHERE p.id = p_project AND p.user_id = p_user AND p.status = 'ready'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  ELSIF p_request = ANY (v_project.history_request_ids) THEN
    RETURN 'duplicate';
  ELSIF v_project.current_edl_version_id IS DISTINCT FROM p_expected THEN
    RETURN 'stale';
  END IF;

  IF p_direction = 'undo' THEN
    SELECT v.parent_version_id INTO v_target FROM edl_versions v
      WHERE v.project_id = p_project AND v.id = p_expected;
    v_redo := v_project.redo_ids || p_expected;
  ELSIF p_direction = 'redo' THEN
    -- Only a child of the current version can follow it.
    SELECT v.id INTO v_target FROM edl_versions v
      WHERE v.project_id = p_project
        AND v.id = v_project.redo_ids[cardinality(v_project.redo_ids)]
        AND v.parent_version_id = p_expected;
    v_redo := trim_array(v_project.redo_ids,
                         least(1, cardinality(v_project.redo_ids)));
  ELSE
    RAISE EXCEPTION 'unknown direction %', p_direction;
  END IF;
  IF v_target IS NULL THEN
    RETURN 'empty';
  END IF;

  UPDATE projects p
    SET current_edl_version_id = v_target,
        redo_ids = v_redo,
        history_request_ids =
          (v_project.history_request_ids || p_request)
            [greatest(1, cardinality(v_project.history_request_ids) - 48):],
        updated_at = now()
    WHERE p.id = p_project;
  RETURN 'recorded';
END;
$$;
