-- 0050: the platform console can COPY the first admin's invite link (Dec 2026), like a school's own "Copy invite
-- link" (0048). Production has no working SMS or email provider yet, so a sent link was lost.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only; the release before this one keeps working (it calls 0008's 13-argument invite_school_admin, which this
-- leaves as it is):
-- - invite_school_admin(..., p_delivery, p_recipient): 0008's function with two more arguments. p_delivery is 'sent'
--   (by SMS or email, as before) or 'link' (handed to the platform owner to share by hand), written to
--   staff_invites.delivery, so accepting a copied link onto an address that already has an account with no password
--   first needs a code sent to that address (src/auth/invites.ts acceptInvite), exactly as for a school's copied link.
--   The platform_audit row says how it went out ('delivery'); for a copied link it also keeps the masked address the
--   link is bound to ('recipient', masked by the API, e.g. a***@school.in), never the link or the token.
--   Everything else (who may call it, the lifecycle and first-admin checks, the row lock, reusing the unclaimed staff
--   record, revoking the school's earlier pending platform invites) is 0008's.
SET LOCAL ROLE migrator;
SET lock_timeout = '5s';

CREATE FUNCTION invite_school_admin(
  p_school_id uuid, p_platform_user_id uuid, p_request_id text, p_staff_id uuid, p_name text, p_channel text,
  p_phone text, p_email text, p_invite_id uuid, p_sent_to_hash text, p_token_hash bytea, p_now timestamptz,
  p_expires_at timestamptz, p_delivery text, p_recipient text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_state text;
  v_user uuid;
  v_found boolean;
  v_revoked int;
BEGIN
  IF p_platform_user_id IS NULL OR p_now IS NULL OR NOT EXISTS (
    SELECT 1 FROM platform_users u WHERE u.id = p_platform_user_id AND u.disabled_at IS NULL AND u.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'invite_school_admin: an enabled platform owner is required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_delivery IS NULL OR p_delivery NOT IN ('sent', 'link') THEN
    RAISE EXCEPTION 'invite_school_admin: delivery is sent or link' USING ERRCODE = 'check_violation';
  END IF;
  SELECT s.lifecycle_state INTO v_state FROM schools s WHERE s.id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite_school_admin: no such school' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF v_state IN ('draft', 'offboarded', 'suspended') THEN
    RAISE EXCEPTION 'invite_school_admin: the school is %', v_state USING ERRCODE = 'OB002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id
     WHERE ur.school_id = p_school_id AND ur.role = 'admin' AND u.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'invite_school_admin: the school already has an admin' USING ERRCODE = 'OB004';
  END IF;

  SELECT st.user_id, true INTO v_user, v_found FROM staff st
   WHERE st.school_id = p_school_id AND st.id = p_staff_id FOR UPDATE;
  IF coalesce(v_found, false) THEN
    -- Only a record a platform invite made, and nobody has claimed (never another of the school's staff).
    IF v_user IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM staff_invites i
       WHERE i.school_id = p_school_id AND i.staff_id = p_staff_id AND i.created_by_platform IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'invite_school_admin: that staff record is not the platform''s to change' USING ERRCODE = 'OB003';
    END IF;
    UPDATE staff st SET name = p_name, phone = p_phone, email = p_email
     WHERE st.school_id = p_school_id AND st.id = p_staff_id;
  ELSE
    INSERT INTO staff (id, school_id, employee_id, name, staff_type, designation, phone, email, joining_date)
    VALUES (
      p_staff_id, p_school_id, 'ADM-' || upper(right(replace(p_staff_id::text, '-', ''), 6)), p_name, 'non_teaching',
      'Administrator', p_phone, p_email, (p_now AT TIME ZONE 'Asia/Kolkata')::date
    );
  END IF;

  UPDATE staff_invites i SET revoked_at = p_now
   WHERE i.school_id = p_school_id AND i.created_by_platform IS NOT NULL
     AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;

  INSERT INTO staff_invites (
    id, school_id, staff_id, roles, channel, sent_to_hash, token_hash, created_by, created_by_platform, created_at,
    expires_at, delivery
  ) VALUES (
    p_invite_id, p_school_id, p_staff_id, ARRAY['admin'], p_channel, p_sent_to_hash, p_token_hash, NULL,
    p_platform_user_id, p_now, p_expires_at, p_delivery
  );

  INSERT INTO platform_audit (
    id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, after, request_id
  ) VALUES (
    gen_random_uuid(), 'platform', 'platform', p_platform_user_id, 'school.admin_invited', 'staff', p_staff_id,
    p_school_id,
    jsonb_build_object('inviteId', p_invite_id, 'channel', p_channel, 'roles', jsonb_build_array('admin'),
                       'replacedPending', v_revoked, 'expiresAt', p_expires_at, 'delivery', p_delivery)
      || CASE WHEN p_delivery = 'link' THEN jsonb_build_object('recipient', p_recipient) ELSE '{}'::jsonb END,
    left(p_request_id, 128)
  );
END
$$;

DO $$
BEGIN
  EXECUTE format(
    'ALTER FUNCTION invite_school_admin(uuid, uuid, text, uuid, text, text, text, text, uuid, text, bytea, timestamptz, timestamptz, text, text) SET search_path = pg_catalog, %I, pg_temp',
    current_schema()
  );
END
$$;
REVOKE ALL ON FUNCTION invite_school_admin(uuid, uuid, text, uuid, text, text, text, text, uuid, text, bytea, timestamptz, timestamptz, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION invite_school_admin(uuid, uuid, text, uuid, text, text, text, text, uuid, text, bytea, timestamptz, timestamptz, text, text) TO platform_app;
