-- How an export ends, SPEC.md §6.5. The function locks the job row first, so of
-- several reports for one job only the first counts.
--
-- Without p_output_key the export failed, and p_error_code says why.
-- Outcomes: recorded, duplicate (this export has already ended), stale (it
-- never existed).
CREATE FUNCTION finish_render(
  p_job uuid,
  p_latency_ms integer,
  p_error_code text,
  p_output_key text,
  p_output_bytes bigint
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_job render_jobs%ROWTYPE;
  v_ok boolean := p_output_key IS NOT NULL;
BEGIN
  SELECT j.* INTO v_job FROM render_jobs j WHERE j.id = p_job FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'stale';
  ELSIF v_job.status IN ('completed', 'failed') THEN
    RETURN 'duplicate';
  END IF;

  UPDATE render_jobs j
    SET status = CASE WHEN v_ok THEN 'completed' ELSE 'failed' END,
        progress_pct = CASE WHEN v_ok THEN 100 ELSE j.progress_pct END,
        output_video_key = p_output_key,
        output_size_bytes = p_output_bytes,
        render_duration_ms = p_latency_ms,
        error_message = CASE WHEN v_ok THEN NULL ELSE p_error_code END,
        completed_at = now()
    WHERE j.id = p_job;
  INSERT INTO pipeline_runs
      (project_id, user_id, stage, attempt_id, provider, latency_ms,
       retry_count, error_code, status)
    VALUES
      (v_job.project_id, v_job.user_id, 'render', p_job, 'remotion',
       p_latency_ms,
       (SELECT count(*) FROM render_jobs j
          WHERE j.edl_version_id = v_job.edl_version_id
            AND j.status = 'failed' AND j.id <> p_job),
       CASE WHEN v_ok THEN NULL ELSE p_error_code END,
       CASE WHEN v_ok THEN 'success' ELSE 'error' END);
  RETURN 'recorded';
END;
$$;
