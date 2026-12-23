-- Refresh rotation, SPEC.md §6.1. Each function is one HTTP call from the app.
-- Both take the family lock first and read token state after it. Under READ
-- COMMITTED every statement sees what earlier lock holders committed.

-- Outcomes: rotated, unknown, expired, revoked, replayed. A replay revokes the
-- family and returns normally, so the revocation commits before the app's 401.
CREATE FUNCTION rotate_refresh_token(p_token_hash text, p_new_token_hash text)
RETURNS TABLE (outcome text, user_id uuid, expires_in integer)
LANGUAGE plpgsql
AS $$
#variable_conflict use_column
DECLARE
  v_family uuid;
  v_token refresh_tokens%ROWTYPE;
  v_now timestamptz;
BEGIN
  SELECT t.family_id INTO v_family
    FROM refresh_tokens t WHERE t.token_hash = p_token_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown', NULL::uuid, 0;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_family::text, 0));
  SELECT t.* INTO v_token
    FROM refresh_tokens t WHERE t.token_hash = p_token_hash;
  v_now := clock_timestamp();

  IF v_token.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked', NULL::uuid, 0;
  ELSIF v_token.consumed_at IS NOT NULL THEN
    UPDATE refresh_tokens t SET revoked_at = v_now
      WHERE t.family_id = v_family AND t.revoked_at IS NULL;
    RETURN QUERY SELECT 'replayed', NULL::uuid, 0;
  ELSIF v_token.expires_at <= v_now THEN
    RETURN QUERY SELECT 'expired', NULL::uuid, 0;
  ELSE
    UPDATE refresh_tokens t SET consumed_at = v_now WHERE t.id = v_token.id;
    -- The successor keeps the family's original deadline.
    INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
      VALUES (v_token.user_id, v_family, p_new_token_hash, v_token.expires_at);
    RETURN QUERY SELECT 'rotated', v_token.user_id,
      floor(extract(epoch FROM v_token.expires_at - v_now))::integer;
  END IF;
END;
$$;
--> statement-breakpoint
-- Takes the same lock, so logout cannot miss a successor being inserted.
CREATE FUNCTION revoke_refresh_family(p_token_hash text)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_family uuid;
BEGIN
  SELECT t.family_id INTO v_family
    FROM refresh_tokens t WHERE t.token_hash = p_token_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_family::text, 0));
  UPDATE refresh_tokens t SET revoked_at = clock_timestamp()
    WHERE t.family_id = v_family AND t.revoked_at IS NULL;
END;
$$;
