-- Disposable local fixture only; apply after native-broker.local-fixture.sql.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE private_auth.local_native_authorization_revisions (
  user_id uuid PRIMARY KEY,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
ALTER TABLE private_auth.local_native_authorization_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_native_authorization_revisions FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE private_auth.local_native_admissions ADD COLUMN authorization_revision bigint NOT NULL DEFAULT 0;

-- Admissions capture the current account revision. Revision changes invalidate
-- older admissions without granting clients a way to change that revision.
CREATE OR REPLACE FUNCTION private_auth.admit_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE current_revision bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('b2-native-recovery:' || p_user_id::text, 0));
  IF EXISTS (SELECT 1 FROM private_auth.local_native_workflows WHERE user_id = p_user_id
      AND purpose = 'recovery' AND state IN ('committing', 'quarantined')) THEN RETURN false; END IF;
  INSERT INTO private_auth.local_native_authorization_revisions (user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  SELECT revision INTO STRICT current_revision FROM private_auth.local_native_authorization_revisions
    WHERE user_id = p_user_id FOR SHARE;
  INSERT INTO private_auth.local_native_admissions (session_id, user_id, authorization_revision)
    VALUES (p_session_id, p_user_id, current_revision) ON CONFLICT (session_id) DO NOTHING;
  RETURN FOUND;
END
$$;
CREATE OR REPLACE FUNCTION private_auth.has_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM private_auth.local_native_admissions AS admission
    JOIN private_auth.local_native_authorization_revisions AS revision ON revision.user_id = admission.user_id
    WHERE admission.session_id = p_session_id AND admission.user_id = p_user_id
      AND admission.authorization_revision = revision.revision)
    AND NOT EXISTS (SELECT 1 FROM private_auth.local_native_workflows WHERE user_id = p_user_id
      AND purpose = 'recovery' AND state IN ('committing', 'quarantined'));
$$;
CREATE TABLE private_auth.local_native_profiles (
  user_id uuid PRIMARY KEY,
  username text, mobile text, name text, dob date, sex text,
  eligible boolean NOT NULL DEFAULT false,
  CHECK (NOT eligible OR (username IS NOT NULL AND name IS NOT NULL AND dob IS NOT NULL AND sex IS NOT NULL))
);
CREATE TABLE private_auth.local_native_profile_operations (
  user_id uuid NOT NULL, operation_id uuid NOT NULL, session_id uuid NOT NULL,
  action text NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE private_auth.local_native_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.local_native_profile_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_native_profiles, private_auth.local_native_profile_operations
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private_auth.local_native_profile(
  p_user_id uuid, p_session_id uuid, p_action text, p_operation_id uuid DEFAULT NULL, p_patch jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  profile private_auth.local_native_profiles%ROWTYPE;
  previous private_auth.local_native_profile_operations%ROWTYPE;
  result jsonb;
  payload jsonb := COALESCE(p_patch, '{}'::jsonb);
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR p_action NOT IN ('read','save','complete','check','operation') THEN
    RAISE EXCEPTION 'request rejected';
  END IF;
  -- Serialize logout/recovery admission removal with the application operation.
  PERFORM 1 FROM private_auth.local_native_admissions
    WHERE user_id = p_user_id AND session_id = p_session_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request rejected'; END IF;
  PERFORM 1 FROM private_auth.local_native_authorization_revisions
    WHERE user_id = p_user_id FOR SHARE;
  IF NOT FOUND OR NOT private_auth.has_local_native_session(p_user_id, p_session_id) THEN
    RAISE EXCEPTION 'request rejected';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('b2-profile:' || p_user_id::text, 0));
  IF p_action = 'operation' THEN
    IF p_operation_id IS NULL THEN RAISE EXCEPTION 'request rejected'; END IF;
    SELECT ops.result INTO result FROM private_auth.local_native_profile_operations AS ops
      WHERE ops.user_id = p_user_id AND ops.operation_id = p_operation_id;
    RETURN result;
  END IF;
  IF p_action IN ('save','complete') THEN
    IF p_operation_id IS NULL OR jsonb_typeof(payload) <> 'object' THEN RAISE EXCEPTION 'request rejected'; END IF;
    SELECT * INTO previous FROM private_auth.local_native_profile_operations
      WHERE user_id = p_user_id AND operation_id = p_operation_id;
    IF FOUND THEN
      IF previous.action <> p_action OR previous.payload <> payload THEN RAISE EXCEPTION 'request rejected'; END IF;
      RETURN previous.result;
    END IF;
  END IF;
  INSERT INTO private_auth.local_native_profiles (user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT profile FROM private_auth.local_native_profiles WHERE user_id = p_user_id FOR UPDATE;
  IF p_action = 'save' THEN
    IF payload = '{}'::jsonb OR EXISTS (SELECT 1 FROM jsonb_object_keys(payload) AS k
      WHERE k NOT IN ('username','mobile','name','dob','sex')) THEN RAISE EXCEPTION 'request rejected'; END IF;
    UPDATE private_auth.local_native_profiles SET
      username = CASE WHEN payload ? 'username' THEN payload->>'username' ELSE username END,
      mobile = CASE WHEN payload ? 'mobile' THEN payload->>'mobile' ELSE mobile END,
      name = CASE WHEN payload ? 'name' THEN payload->>'name' ELSE name END,
      dob = CASE WHEN payload ? 'dob' THEN (payload->>'dob')::date ELSE dob END,
      sex = CASE WHEN payload ? 'sex' THEN payload->>'sex' ELSE sex END
      WHERE user_id = p_user_id RETURNING * INTO profile;
  ELSIF p_action = 'complete' THEN
    IF profile.username IS NULL OR profile.name IS NULL OR profile.dob IS NULL OR profile.sex IS NULL THEN
      RAISE EXCEPTION 'request rejected';
    END IF;
    UPDATE private_auth.local_native_profiles SET eligible = true WHERE user_id = p_user_id RETURNING * INTO profile;
  END IF;
  IF p_action = 'check' THEN RETURN to_jsonb(profile.eligible); END IF;
  result := jsonb_build_object('profile', jsonb_build_object('username', profile.username, 'mobile', profile.mobile,
      'name', profile.name, 'dob', profile.dob, 'sex', profile.sex), 'eligible', profile.eligible,
      'stage', CASE WHEN profile.username IS NULL THEN 'account_setup' WHEN profile.name IS NULL THEN 'name'
        WHEN profile.dob IS NULL THEN 'dob' WHEN profile.sex IS NULL THEN 'sex'
        WHEN NOT profile.eligible THEN 'completion' ELSE 'eligible' END);
  IF p_action IN ('save','complete') THEN
    result := result || jsonb_build_object('operationId', p_operation_id);
    INSERT INTO private_auth.local_native_profile_operations VALUES
      (p_user_id, p_operation_id, p_session_id, p_action, payload, result);
  END IF;
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION private_auth.local_native_profile(uuid,uuid,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_auth.local_native_profile(uuid,uuid,text,uuid,jsonb) TO service_role;
COMMIT;
