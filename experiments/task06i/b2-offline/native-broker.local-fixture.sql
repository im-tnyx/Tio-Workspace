-- Additional fixture for the opt-in disposable B2 broker experiment.
-- Apply after schema.prototype.sql. This fixture is outside the migration tree.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE private_auth.local_native_admissions (
    session_id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    admitted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private_auth.local_native_admissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_native_admissions FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private_auth.admit_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
    WITH admission AS (
        INSERT INTO private_auth.local_native_admissions (session_id, user_id)
        VALUES (p_session_id, p_user_id)
        ON CONFLICT (session_id) DO NOTHING
        RETURNING session_id
    )
    SELECT EXISTS (SELECT 1 FROM admission);
$$;

CREATE FUNCTION private_auth.has_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (
        SELECT 1 FROM private_auth.local_native_admissions
        WHERE session_id = p_session_id AND user_id = p_user_id
    );
$$;

REVOKE ALL ON FUNCTION private_auth.admit_local_native_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private_auth.has_local_native_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_auth.admit_local_native_session(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.has_local_native_session(uuid, uuid) TO service_role;
COMMIT;
