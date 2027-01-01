-- Disposable local fixture only. Apply after native-profile.local-fixture.sql.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE b2_resource_broker NOLOGIN NOINHERIT;
GRANT b2_resource_broker TO authenticator;
GRANT USAGE ON SCHEMA private_auth TO b2_resource_broker;
ALTER TABLE private_auth.local_native_authorization_revisions
  ADD COLUMN restricted boolean NOT NULL DEFAULT false;

CREATE TABLE private_auth.local_native_resource (
  user_id uuid PRIMARY KEY, value text NOT NULL CHECK (length(value) BETWEEN 1 AND 120)
);
CREATE TABLE private_auth.local_native_resource_operations (
  user_id uuid NOT NULL, operation_id uuid NOT NULL, value text NOT NULL, result jsonb NOT NULL,
  PRIMARY KEY (user_id, operation_id)
);
ALTER TABLE private_auth.local_native_resource ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.local_native_resource_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_native_resource, private_auth.local_native_resource_operations
  FROM PUBLIC, anon, authenticated, service_role, b2_resource_broker;

-- Caller identity is supplied only by the local Edge broker, after live Auth
-- validation. Locks make admission removal, revision/restriction updates and
-- eligibility changes serialize with the protected database operation.
CREATE FUNCTION private_auth.assert_local_resource_access(p_user_id uuid, p_session_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL THEN RAISE EXCEPTION 'request rejected'; END IF;
  PERFORM 1 FROM private_auth.local_native_admissions
    WHERE user_id = p_user_id AND session_id = p_session_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request rejected'; END IF;
  PERFORM 1 FROM private_auth.local_native_authorization_revisions
    WHERE user_id = p_user_id AND restricted = false FOR SHARE;
  IF NOT FOUND OR NOT private_auth.has_local_native_session(p_user_id, p_session_id) THEN
    RAISE EXCEPTION 'request rejected';
  END IF;
  PERFORM 1 FROM private_auth.local_native_profiles WHERE user_id = p_user_id AND eligible = true FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request rejected'; END IF;
END
$$;

CREATE FUNCTION private_auth.read_local_resource(p_user_id uuid, p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private_auth.assert_local_resource_access(p_user_id, p_session_id);
  SELECT jsonb_build_object('value', value) INTO result FROM private_auth.local_native_resource WHERE user_id = p_user_id;
  RETURN COALESCE(result, jsonb_build_object('value', NULL));
END
$$;

CREATE FUNCTION private_auth.write_local_resource(p_user_id uuid, p_session_id uuid, p_operation_id uuid, p_value text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE prior private_auth.local_native_resource_operations%ROWTYPE; response jsonb;
BEGIN
  PERFORM private_auth.assert_local_resource_access(p_user_id, p_session_id);
  IF p_operation_id IS NULL OR p_value IS NULL OR length(p_value) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'request rejected';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('b2-resource:' || p_user_id::text, 0));
  SELECT * INTO prior FROM private_auth.local_native_resource_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF prior.value <> p_value THEN RAISE EXCEPTION 'request rejected'; END IF;
    RETURN prior.result;
  END IF;
  INSERT INTO private_auth.local_native_resource (user_id, value) VALUES (p_user_id, p_value)
    ON CONFLICT (user_id) DO UPDATE SET value = EXCLUDED.value;
  response := jsonb_build_object('operationId', p_operation_id, 'value', p_value);
  INSERT INTO private_auth.local_native_resource_operations VALUES (p_user_id, p_operation_id, p_value, response);
  RETURN response;
END
$$;

CREATE FUNCTION private_auth.read_local_resource_operation(p_user_id uuid, p_session_id uuid, p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE response jsonb;
BEGIN
  PERFORM private_auth.assert_local_resource_access(p_user_id, p_session_id);
  IF p_operation_id IS NULL THEN RAISE EXCEPTION 'request rejected'; END IF;
  SELECT result INTO response FROM private_auth.local_native_resource_operations
    WHERE user_id = p_user_id AND operation_id = p_operation_id;
  RETURN response;
END
$$;

CREATE FUNCTION private_auth.authorize_local_edge(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM private_auth.assert_local_resource_access(p_user_id, p_session_id);
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION private_auth.assert_local_resource_access(uuid,uuid),
  private_auth.read_local_resource(uuid,uuid), private_auth.write_local_resource(uuid,uuid,uuid,text),
  private_auth.read_local_resource_operation(uuid,uuid,uuid), private_auth.authorize_local_edge(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, b2_resource_broker;
GRANT EXECUTE ON FUNCTION private_auth.read_local_resource(uuid,uuid),
  private_auth.write_local_resource(uuid,uuid,uuid,text),
  private_auth.read_local_resource_operation(uuid,uuid,uuid), private_auth.authorize_local_edge(uuid,uuid)
  TO b2_resource_broker;
COMMIT;
