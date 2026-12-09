-- 0048: "Copy invite link" (launch fix, Dec 2026) marks how an invite went out, and adds a code purpose for proving
-- an invite's address.
-- Forward-only: never edit this file once merged; add a new numbered migration instead.
--
-- Expand only; the release before this one keeps working:
-- - staff_invites.delivery: 'sent' (by SMS or email, the only kind before: every existing row, and every row the
--   previous release or invite_school_admin writes, by the default) or 'link' (handed to the inviter to share by hand).
--   A copied link doesn't prove its address the way a sent one does, so accepting it needs a code sent to that address
--   when the address already has an account with no password (src/auth/invites.ts). Fixed once made, like the rest of
--   an invite (0008's staff_invites_inviter_fixed covers the older columns).
-- - otp_challenges.purpose gains 'invite_address': that code. The previous release never writes it.
SET LOCAL ROLE migrator;
SET lock_timeout = '5s';

ALTER TABLE staff_invites
  ADD COLUMN delivery text NOT NULL DEFAULT 'sent' CHECK (delivery IN ('sent', 'link'));

CREATE FUNCTION staff_invites_delivery_fixed() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.delivery IS DISTINCT FROM OLD.delivery THEN
    RAISE EXCEPTION 'staff_invites: an invite only ever gets accepted or revoked'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER staff_invites_delivery_fixed BEFORE UPDATE ON staff_invites
  FOR EACH ROW EXECUTE FUNCTION staff_invites_delivery_fixed();

ALTER TABLE otp_challenges DROP CONSTRAINT otp_challenges_purpose_check;
ALTER TABLE otp_challenges ADD CONSTRAINT otp_challenges_purpose_check
  CHECK (purpose IN ('parent_sign_in', 'password_reset', 'invite_address')) NOT VALID;
ALTER TABLE otp_challenges VALIDATE CONSTRAINT otp_challenges_purpose_check;
