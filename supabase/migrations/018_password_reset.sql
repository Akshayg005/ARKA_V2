-- Migration 018: look up an account by email address
--
-- The forgot-password flow has to answer "is there an account for this email?"
-- before it sends anything. Emails live in auth.users, which the anon and
-- authenticated roles cannot read, and `profiles` has no email column.
--
-- The alternative was auth.admin.listUsers(), which pages through every user in
-- the project to find one row. That is fine with ten users and unusable with
-- ten thousand — and it pulls every user's email into application memory to
-- answer a yes/no question.
--
-- SECURITY DEFINER so it can read auth.users, returning only a boolean. It
-- cannot be used to enumerate or to extract anything beyond existence, which
-- the signup flow already reveals.

CREATE OR REPLACE FUNCTION public.account_exists_for_email(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users
    -- Case-insensitive: GoTrue stores addresses lowercased, but a user typing
    -- their own address at a reset prompt will not necessarily match that.
    WHERE lower(email) = lower(trim(p_email))
  );
$$;

-- Only the service role calls this. The backend holds that key; no browser
-- session should be able to probe which addresses are registered.
REVOKE ALL ON FUNCTION public.account_exists_for_email(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.account_exists_for_email(TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.account_exists_for_email(TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.account_exists_for_email(TEXT) TO service_role;

COMMENT ON FUNCTION public.account_exists_for_email(TEXT) IS
  'Whether an auth.users row exists for this email. Service role only; used by '
  'the forgot-password flow to tell an unknown address from a real one.';
