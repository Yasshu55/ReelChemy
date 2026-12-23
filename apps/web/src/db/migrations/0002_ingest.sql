-- How an ingest attempt ends, SPEC.md §6.3. Both functions lock the project row
-- first, so of several reports for one attempt only the first counts.
--
-- Outcomes: recorded, duplicate (this attempt has already ended), stale (no
-- project is on this attempt any more, or it never existed).

CREATE FUNCTION fail_ingest(p_job uuid, p_error_code text, p_latency_ms integer)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_project projects%ROWTYPE;
BEGIN
  SELECT p.* INTO v_project
    FROM projects p WHERE p.ingest_job_id = p_job FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  ELSIF v_project.status <> 'ingesting' THEN
    RETURN 'duplicate';
  END IF;

  UPDATE projects p
    SET status = 'failed', error_message = p_error_code, updated_at = now()
    WHERE p.id = v_project.id;
  INSERT INTO pipeline_runs
      (project_id, user_id, stage, attempt_id, provider, latency_ms,
       retry_count, error_code, status)
    VALUES
      (v_project.id, v_project.user_id, 'ingest', p_job, v_project.stt_provider,
       p_latency_ms,
       (SELECT count(*) FROM pipeline_runs r
          WHERE r.project_id = v_project.id AND r.stage = 'ingest'),
       p_error_code, 'error');
  RETURN 'recorded';
END;
$$;
--> statement-breakpoint
-- Saves the evidence, creates version 1 and marks the project ready, or does
-- none of it.
CREATE FUNCTION complete_ingest(
  p_job uuid,
  p_latency_ms integer,
  p_duration_ms integer,
  p_playback_key text,
  p_audio_key text,
  p_model text,
  p_transcript_raw jsonb,
  p_transcript jsonb,
  p_silences jsonb,
  p_edl jsonb
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_project projects%ROWTYPE;
  v_version uuid;
BEGIN
  SELECT p.* INTO v_project
    FROM projects p WHERE p.ingest_job_id = p_job FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  ELSIF v_project.status <> 'ingesting' THEN
    RETURN 'duplicate';
  END IF;

  INSERT INTO edl_versions
      (project_id, version_number, request_id, source, edl_json)
    VALUES (v_project.id, 1, p_job, 'initial_auto', p_edl)
    RETURNING id INTO v_version;
  UPDATE projects p
    SET status = 'ready',
        error_message = NULL,
        raw_duration_ms = p_duration_ms,
        playback_key = p_playback_key,
        audio_key = p_audio_key,
        transcript_raw_json = p_transcript_raw,
        normalized_transcript_json = p_transcript,
        silences_json = p_silences,
        current_edl_version_id = v_version,
        updated_at = now()
    WHERE p.id = v_project.id;
  INSERT INTO pipeline_runs
      (project_id, user_id, stage, attempt_id, provider, model, latency_ms,
       retry_count, status)
    VALUES
      (v_project.id, v_project.user_id, 'ingest', p_job, v_project.stt_provider,
       p_model, p_latency_ms,
       (SELECT count(*) FROM pipeline_runs r
          WHERE r.project_id = v_project.id AND r.stage = 'ingest'),
       'success');
  RETURN 'recorded';
END;
$$;
