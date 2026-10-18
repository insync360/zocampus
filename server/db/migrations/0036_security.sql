-- Security hardening (Prompt 36). docs/security/ has the threat model and the ASVS review this comes from.
--
-- 1. sign_off_handover (0011, SECURITY DEFINER, app_user): it checked that the signer is an enabled admin of the
--    transaction's own school, but took the signer's user id from its caller. It now also requires that id to be the
--    transaction's own actor (app_actor_id(), which withSchool sets from the session), so a bug in a code path can't
--    sign the handover in another admin's name. The body is 0011's, unchanged otherwise. CREATE OR REPLACE keeps the
--    owner and the grants; the search_path setting is set again (a replace drops it) and EXECUTE is restated.

CREATE OR REPLACE FUNCTION sign_off_handover(p_school_id uuid, p_user_id uuid, p_request_id text, p_now timestamptz)
RETURNS TABLE (signed_at timestamptz, go_live_on date, billing_starts_on date)
LANGUAGE plpgsql SECURITY DEFINER
AS $$
#variable_conflict use_column
DECLARE
  v_state text;
  v_training boolean;
  v_signed timestamptz;
  v_ticked int;
BEGIN
  -- Only for the school the calling transaction is in (withSchool), so a request can never sign another school.
  IF p_school_id IS NULL OR p_school_id IS DISTINCT FROM app_school_id() OR p_user_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION 'sign_off_handover: not this school' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Prompt 36: the signer is the transaction's own actor (withSchool's app.actor_id, from the session), so a code
  -- path can never sign in another admin's name.
  IF p_user_id IS DISTINCT FROM app_actor_id() THEN
    RAISE EXCEPTION 'sign_off_handover: only the signed-in admin signs, as themselves' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.school_id = p_school_id AND ur.user_id = p_user_id AND ur.role = 'admin' AND u.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'sign_off_handover: only the school''s admin signs' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.lifecycle_state, s.is_training, s.handover_signed_at INTO v_state, v_training, v_signed
    FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF v_signed IS NOT NULL THEN
    RAISE EXCEPTION 'sign_off_handover: already signed' USING ERRCODE = 'HO002';
  END IF;
  IF v_training THEN
    RAISE EXCEPTION 'sign_off_handover: a training sandbox never goes live' USING ERRCODE = 'LC005';
  END IF;
  IF v_state IS DISTINCT FROM 'handover' THEN
    RAISE EXCEPTION 'sign_off_handover: the school is %', v_state USING ERRCODE = 'HO001';
  END IF;
  SELECT count(*) INTO v_ticked FROM handover_checklist c
   WHERE c.school_id = p_school_id AND c.ticked AND c.item = ANY (handover_items());
  IF v_ticked < cardinality(handover_items()) THEN
    RAISE EXCEPTION 'sign_off_handover: % of % checklist items ticked', v_ticked, cardinality(handover_items())
      USING ERRCODE = 'HO003';
  END IF;

  UPDATE schools s SET handover_signed_at = p_now, handover_signed_by = p_user_id WHERE s.id = p_school_id;
  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'user', p_user_id, 'school.handover_signed', 'school', p_school_id, p_school_id,
    jsonb_build_object('signedAt', p_now), left(p_request_id, 128)
  );
  PERFORM school_lifecycle_move(
    p_school_id, 'handover', 'live', 'user', p_user_id, 'Handover signed by the school admin', p_request_id, p_now
  );
  RETURN QUERY SELECT s.handover_signed_at, s.go_live_on, s.billing_starts_on FROM schools s WHERE s.id = p_school_id;
END
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION sign_off_handover(uuid, uuid, text, timestamptz) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
END
$$;

REVOKE ALL ON FUNCTION sign_off_handover(uuid, uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sign_off_handover(uuid, uuid, text, timestamptz) TO app_user;
