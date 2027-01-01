-- Additional fixture for the opt-in disposable B2 broker experiment.
-- Apply after schema.prototype.sql. This fixture is outside the migration tree.
\set ON_ERROR_STOP on
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE TABLE private_auth.local_native_admissions (
    session_id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    admitted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private_auth.local_native_admissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_native_admissions FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private_auth.local_native_workflows (
    email text PRIMARY KEY,
    id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
    purpose text CHECK (purpose IN ('signup', 'recovery')),
    state text NOT NULL DEFAULT 'closed'
        CHECK (state IN ('sending', 'waiting', 'verifying', 'verified', 'committing', 'closed', 'quarantined')),
    sends timestamptz[] NOT NULL DEFAULT '{}',
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    expires_at timestamptz,
    cooldown_until timestamptz,
    user_id uuid,
    session_id uuid,
    signup_resume_user_id uuid,
    handle_digest text UNIQUE,
    sealed jsonb
);
ALTER TABLE private_auth.local_native_workflows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_native_workflows FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX local_native_workflows_expiry
    ON private_auth.local_native_workflows (expires_at, id) WHERE state = 'verified';

CREATE FUNCTION private_auth.admit_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('b2-native-recovery:' || p_user_id::text, 0));
    IF EXISTS (SELECT 1 FROM private_auth.local_native_workflows WHERE user_id = p_user_id
        AND purpose = 'recovery' AND state IN ('committing', 'quarantined')) THEN
        RETURN false;
    END IF;
    INSERT INTO private_auth.local_native_admissions (session_id, user_id)
    VALUES (p_session_id, p_user_id) ON CONFLICT (session_id) DO NOTHING;
    RETURN FOUND;
END
$$;

CREATE FUNCTION private_auth.has_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
    SELECT EXISTS (
        SELECT 1 FROM private_auth.local_native_admissions
        WHERE session_id = p_session_id AND user_id = p_user_id
    ) AND NOT EXISTS (
        SELECT 1 FROM private_auth.local_native_workflows WHERE user_id = p_user_id
        AND purpose = 'recovery' AND state IN ('committing', 'quarantined')
    );
$$;

CREATE FUNCTION private_auth.remove_local_native_session(p_user_id uuid, p_session_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
    WITH removed AS (
        DELETE FROM private_auth.local_native_admissions
        WHERE user_id = p_user_id AND session_id = p_session_id
        RETURNING session_id
    )
    SELECT EXISTS (SELECT 1 FROM removed);
$$;

CREATE FUNCTION private_auth.clear_expired_local_native_workflows()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE removed integer;
BEGIN
    WITH expired AS (
        SELECT id FROM private_auth.local_native_workflows
        WHERE state = 'verified' AND expires_at <= statement_timestamp()
        ORDER BY expires_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE private_auth.local_native_workflows AS workflow
    SET state = 'closed', sealed = NULL, handle_digest = NULL
    FROM expired WHERE workflow.id = expired.id;
    GET DIAGNOSTICS removed = ROW_COUNT;
    RETURN removed;
END
$$;

CREATE FUNCTION private_auth.reserve_local_native_otp(p_email text, p_purpose text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    workflow private_auth.local_native_workflows%ROWTYPE;
    recent timestamptz[];
    current_timepoint timestamptz;
BEGIN
    IF p_email IS NULL OR p_email <> lower(btrim(p_email)) OR length(p_email) NOT BETWEEN 1 AND 254
       OR p_purpose IS NULL OR p_purpose NOT IN ('signup', 'recovery') THEN
        RETURN NULL;
    END IF;
    PERFORM private_auth.clear_expired_local_native_workflows();
    INSERT INTO private_auth.local_native_workflows (email) VALUES (p_email) ON CONFLICT DO NOTHING;
    SELECT * INTO STRICT workflow FROM private_auth.local_native_workflows WHERE email = p_email FOR UPDATE;
    -- A queued request must use the time at which it acquired the email lock.
    current_timepoint := clock_timestamp();
    IF workflow.state IN ('sending', 'verifying', 'committing', 'quarantined')
       OR (workflow.state = 'verified' AND workflow.expires_at > current_timepoint)
       OR (p_purpose = 'signup' AND workflow.signup_resume_user_id IS NOT NULL)
       OR workflow.cooldown_until > current_timepoint THEN
        RETURN NULL;
    END IF;
    SELECT ARRAY(SELECT sent FROM unnest(workflow.sends) AS sent
        WHERE sent > current_timepoint - interval '1 hour' ORDER BY sent) INTO recent;
    IF cardinality(recent) >= 5 OR recent[cardinality(recent)] > current_timepoint - interval '60 seconds' THEN
        RETURN NULL;
    END IF;
    UPDATE private_auth.local_native_workflows
    SET id = gen_random_uuid(), purpose = p_purpose, state = 'sending',
        sends = array_append(recent, current_timepoint), attempts = 0,
        expires_at = current_timepoint + interval '10 minutes', cooldown_until = NULL,
        user_id = NULL, session_id = NULL, handle_digest = NULL, sealed = NULL
    WHERE email = p_email RETURNING id INTO workflow.id;
    RETURN workflow.id;
END
$$;

CREATE FUNCTION private_auth.start_local_native_verification(p_email text, p_purpose text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE workflow_id uuid;
BEGIN
    SELECT id INTO workflow_id FROM private_auth.local_native_workflows
    WHERE email = p_email AND purpose = p_purpose AND state = 'waiting' AND attempts < 5 FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE private_auth.local_native_workflows SET state = 'verifying', attempts = attempts + 1
    WHERE id = workflow_id AND expires_at > clock_timestamp()
    RETURNING id INTO workflow_id;
    RETURN workflow_id;
END
$$;

CREATE FUNCTION private_auth.move_local_native_workflow(p_id uuid, p_from text, p_to text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM 1 FROM private_auth.local_native_workflows WHERE id = p_id AND state = p_from FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_from = 'sending' AND p_to IN ('waiting', 'closed', 'quarantined') THEN
        -- Anchor the same reserved slot at the provider outcome. A slow send
        -- cannot shorten the next interval or extend the original OTP lifetime.
        UPDATE private_auth.local_native_workflows
        SET state = p_to, sends[cardinality(sends)] = GREATEST(sends[cardinality(sends)], clock_timestamp())
        WHERE id = p_id AND cardinality(sends) > 0;
        RETURN FOUND;
    END IF;
    IF (p_from = 'verifying' AND p_to IN ('wrong_code', 'quarantined')) OR
       (p_from = 'verified' AND p_to = 'quarantined') OR
       (p_from = 'committing' AND p_to IN ('closed', 'quarantined')) THEN
        UPDATE private_auth.local_native_workflows
        SET state = CASE WHEN p_to = 'wrong_code' THEN
                        CASE WHEN attempts >= 5 THEN 'closed' ELSE 'waiting' END ELSE p_to END,
            cooldown_until = CASE WHEN p_to = 'wrong_code' AND attempts >= 5
                             THEN clock_timestamp() + interval '15 minutes' ELSE cooldown_until END,
            signup_resume_user_id = CASE WHEN p_from = 'committing' AND p_to = 'closed'
                                    THEN NULL ELSE signup_resume_user_id END,
            handle_digest = NULL, sealed = NULL
        WHERE id = p_id AND state = p_from;
        RETURN FOUND;
    END IF;
    RETURN false;
END
$$;

CREATE FUNCTION private_auth.save_local_native_workflow(
    p_id uuid, p_user_id uuid, p_session_id uuid, p_handle_digest text, p_sealed jsonb, p_exp bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    PERFORM 1 FROM private_auth.local_native_workflows WHERE id = p_id AND state = 'verifying' FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE private_auth.local_native_workflows
    SET state = 'verified', user_id = p_user_id, session_id = p_session_id,
        signup_resume_user_id = CASE WHEN purpose = 'signup' THEN p_user_id ELSE signup_resume_user_id END,
        handle_digest = p_handle_digest, sealed = p_sealed,
        expires_at = LEAST(expires_at, to_timestamp(p_exp) - interval '15 seconds')
    WHERE id = p_id AND state = 'verifying' AND expires_at > clock_timestamp()
        AND (signup_resume_user_id IS NULL OR signup_resume_user_id = p_user_id)
        AND to_timestamp(p_exp) > clock_timestamp() + interval '15 seconds';
    RETURN FOUND;
END
$$;

CREATE FUNCTION private_auth.claim_local_native_workflow(p_email text, p_purpose text, p_handle_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE workflow private_auth.local_native_workflows%ROWTYPE;
BEGIN
    SELECT * INTO workflow FROM private_auth.local_native_workflows
    WHERE email = p_email AND purpose = p_purpose AND handle_digest = p_handle_digest AND state = 'verified'
    FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('b2-native-recovery:' || workflow.user_id::text, 0));
    IF workflow.expires_at IS NULL OR workflow.expires_at <= clock_timestamp() THEN
        UPDATE private_auth.local_native_workflows SET state = 'closed', sealed = NULL, handle_digest = NULL
        WHERE id = workflow.id;
        RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM private_auth.local_native_workflows WHERE user_id = workflow.user_id
        AND id <> workflow.id AND state IN ('committing', 'quarantined')) THEN RETURN NULL; END IF;
    IF p_purpose = 'recovery' THEN
        DELETE FROM private_auth.local_native_admissions WHERE user_id = workflow.user_id;
    END IF;
    UPDATE private_auth.local_native_workflows SET state = 'committing', handle_digest = NULL, sealed = NULL
    WHERE id = workflow.id;
    RETURN jsonb_build_object('id', workflow.id, 'user_id', workflow.user_id, 'session_id', workflow.session_id,
        'sealed', workflow.sealed);
END
$$;

-- The hook classifies native issuance only. The application admission remains
-- solely in the broker and is checked on every online use.
CREATE OR REPLACE FUNCTION private_auth.custom_access_token_hook(event jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    issuance text := event->>'authentication_method';
    methods jsonb := event->'claims'->'amr';
    method text;
BEGIN
    IF jsonb_typeof(methods) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Unsupported methods'; END IF;
    IF jsonb_array_length(methods) <> 1 THEN RAISE EXCEPTION 'Unsupported methods'; END IF;
    method := methods->0->>'method';
    IF method IS NULL OR method NOT IN ('password', 'otp') OR issuance IS NULL
        OR (issuance <> method AND issuance <> 'token_refresh') THEN
        RAISE EXCEPTION 'Unsupported authentication method';
    END IF;
    RETURN event;
END
$$;

REVOKE ALL ON FUNCTION private_auth.admit_local_native_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private_auth.has_local_native_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_auth.admit_local_native_session(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.has_local_native_session(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION private_auth.remove_local_native_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_auth.remove_local_native_session(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION private_auth.reserve_local_native_otp(text, text),
    private_auth.start_local_native_verification(text, text), private_auth.move_local_native_workflow(uuid, text, text),
    private_auth.save_local_native_workflow(uuid, uuid, uuid, text, jsonb, bigint),
    private_auth.claim_local_native_workflow(text, text, text),
    private_auth.clear_expired_local_native_workflows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_auth.reserve_local_native_otp(text, text),
    private_auth.start_local_native_verification(text, text), private_auth.move_local_native_workflow(uuid, text, text),
    private_auth.save_local_native_workflow(uuid, uuid, uuid, text, jsonb, bigint),
    private_auth.claim_local_native_workflow(text, text, text),
    private_auth.clear_expired_local_native_workflows() TO service_role;

-- Keep cleanup in the pinned disposable database. Each scheduled invocation
-- erases at most one batch and makes no provider or network calls.
SELECT cron.schedule('b2-local-native-expiry', '* * * * *',
    $job$SET statement_timeout = '5s'; SELECT private_auth.clear_expired_local_native_workflows();$job$);
COMMIT;
