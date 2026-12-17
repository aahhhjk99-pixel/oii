-- Additive: lets an authenticated account read only its own profile row.
-- Used as a fallback for /api/me when the server's privileged key is unavailable.
-- Column-level grant limits exposure to the profile columns the app needs; no write access is granted.

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT (user_id, full_name, email, role, is_active, must_change_password)
    ON TABLE public.app_users TO authenticated;

DROP POLICY IF EXISTS app_users_self_select ON public.app_users;
CREATE POLICY app_users_self_select
    ON public.app_users
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);
