-- OFFLINE PROTOTYPE ONLY. Never apply to hosted Supabase or deploy as a migration.
-- Extracted from accepted architecture Section 8.3 for local implementation review.
-- PostgreSQL Migration (Draft Specification — Proposed Design, Not Yet Implemented)
CREATE SCHEMA IF NOT EXISTS private_auth;

CREATE TYPE private_auth.challenge_purpose AS ENUM (
    'signup_initial_password',
    'recovery_password_reset'
);

CREATE TYPE private_auth.challenge_status AS ENUM (
    'issued',
    'pending_provisioning',
    'consumed',
    'provisioning_failed_retryable',
    'failed_terminal',
    'superseded'
);

CREATE TYPE private_auth.operation_type AS ENUM (
    'create_provisional_user',
    'enroll_initial_password',
    'recovery_password_reset'
);

CREATE TYPE private_auth.operation_status AS ENUM (
    'claimed',
    'executing',
    'reconciling',
    'completed',
    'failed_retryable',
    'quarantined_indeterminate',
    'failed_terminal'
);

-- Identity Lifecycle State Machine ENUM (Stage 1 & 2 — R11)
CREATE TYPE private_auth.lifecycle_stage AS ENUM (
    'provisional_created',        -- Unconfirmed provisional user; provider-generated inaccessible credential is not enrollment
    'enrollment_pending',         -- Verified signup challenge actively executing password enrollment lease
    'enrolled_password_complete', -- Password successfully enrolled; permanently ineligible for initial signup enrollment
    'quarantined_indeterminate'   -- Unresolved or ambiguous external mutation; blocked from conflicting operations until operator reconciliation
);

-- Identity-Level Cooldown Ledger (P1-2, P1-3, R5 & R6: Transactionally initialized, rolled over & non-extensible)
CREATE TABLE private_auth.challenge_cooldown_ledger (
    normalized_email TEXT NOT NULL,
    purpose private_auth.challenge_purpose NOT NULL,
    consecutive_failed_attempts INT NOT NULL DEFAULT 0,
    cooldown_until TIMESTAMPTZ,
    last_failed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (normalized_email, purpose)
);

CREATE TABLE private_auth.auth_challenges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    challenge_id UUID UNIQUE NOT NULL DEFAULT gen_random_uuid(),
    normalized_email TEXT NOT NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL, -- Decoupled: user deletion does not cascade-purge active challenge or operation
    purpose private_auth.challenge_purpose NOT NULL,
    status private_auth.challenge_status NOT NULL DEFAULT 'issued',
    code_hash TEXT NOT NULL, -- encode(extensions.hmac(code::bytea, server_pepper::bytea, 'sha256'), 'hex')
    provisioning_grant_id UUID UNIQUE,
    issued_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    verified_at TIMESTAMPTZ,
    grant_expires_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp() + INTERVAL '10 minutes'),
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX idx_auth_challenges_lookup
ON private_auth.auth_challenges (challenge_id, normalized_email, purpose)
WHERE status = 'issued' AND consumed_at IS NULL;

-- Durable Identity Lifecycle State Table (P1-3, P1-5 & R11 — Stage 1 & 2)
-- Tracks provisional creation provenance, enrollment completion, and indeterminate quarantines decoupled from challenge retention
CREATE TABLE private_auth.identity_lifecycle (
    user_id UUID PRIMARY KEY, -- Decoupled from auth.users foreign key cascade; preserves lifecycle provenance & quarantine evidence (H6 — PRRT_kwDOVtCmZc66HSz0)
    normalized_email TEXT NOT NULL UNIQUE,
    lifecycle_stage private_auth.lifecycle_stage NOT NULL,
    provisional_password_digest TEXT, -- SHA-256 of the provider-generated hash; never the hash or user password
    provisional_created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    enrolled_at TIMESTAMPTZ,
    quarantined_at TIMESTAMPTZ,
    quarantine_reason TEXT,
    last_challenge_id UUID,
    last_operation_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX idx_identity_lifecycle_lookup
ON private_auth.identity_lifecycle (normalized_email, lifecycle_stage);

-- Durable Operation Ledger with Identity Fencing & Quarantine (P1-3, P1-4, P1-5, P2-7, R9 & R11 Decoupled)
CREATE TABLE private_auth.admin_operation_ledger (
    operation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    challenge_id UUID NOT NULL, -- Provenance identifier from verified auth_challenges (decoupled from cascade)
    normalized_email TEXT NOT NULL,
    target_user_id UUID, -- Identity identifier (decoupled from auth.users cascade)
    operation_type private_auth.operation_type NOT NULL,
    status private_auth.operation_status NOT NULL DEFAULT 'claimed',
    worker_lease_id UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp() + INTERVAL '30 seconds'),
    fencing_token BIGINT NOT NULL DEFAULT 1,
    attempt_count INT NOT NULL DEFAULT 1,
    idempotency_payload_hash TEXT NOT NULL,
    error_log TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ,
    CONSTRAINT uq_admin_ledger_challenge_operation UNIQUE (challenge_id, operation_type)
);

-- Initial Enrollment Uniqueness: Strictly once per identity (P1-3 & P1-5)
CREATE UNIQUE INDEX uq_admin_ledger_single_enrollment_user
ON private_auth.admin_operation_ledger (target_user_id)
WHERE operation_type = 'enroll_initial_password'
  AND status IN ('claimed', 'executing', 'reconciling', 'completed', 'quarantined_indeterminate');

CREATE UNIQUE INDEX uq_admin_ledger_single_enrollment_email
ON private_auth.admin_operation_ledger (normalized_email)
WHERE operation_type = 'enroll_initial_password'
  AND status IN ('claimed', 'executing', 'reconciling', 'completed', 'quarantined_indeterminate');

-- Provisional Creation Serialization & Active Lease Guards (Stage 1 — R11)
CREATE UNIQUE INDEX uq_admin_ledger_active_creation_email
ON private_auth.admin_operation_ledger (normalized_email)
WHERE operation_type = 'create_provisional_user'
  AND status IN ('claimed', 'executing', 'reconciling', 'quarantined_indeterminate');

CREATE UNIQUE INDEX uq_admin_ledger_creation_user
ON private_auth.admin_operation_ledger (target_user_id)
WHERE operation_type = 'create_provisional_user'
  AND status = 'completed';

-- Password Recovery Uniqueness: Repeatable over lifecycle; blocks only active/quarantined operations (P1-3 & P1-4)
CREATE UNIQUE INDEX uq_admin_ledger_active_recovery_user
ON private_auth.admin_operation_ledger (target_user_id)
WHERE operation_type = 'recovery_password_reset'
  AND status IN ('claimed', 'executing', 'reconciling', 'quarantined_indeterminate');

CREATE UNIQUE INDEX uq_admin_ledger_active_recovery_email
ON private_auth.admin_operation_ledger (normalized_email)
WHERE operation_type = 'recovery_password_reset'
  AND status IN ('claimed', 'executing', 'reconciling', 'quarantined_indeterminate');

CREATE INDEX idx_admin_operation_ledger_active
ON private_auth.admin_operation_ledger (challenge_id, status)
WHERE status IN ('claimed', 'executing', 'reconciling', 'quarantined_indeterminate');

CREATE TABLE private_auth.email_send_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    normalized_email TEXT NOT NULL,
    purpose private_auth.challenge_purpose NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('reserved', 'sent', 'failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX idx_email_send_log_window
ON private_auth.email_send_log (normalized_email, created_at DESC);

-- Serialized Quota Reservation & Cooldown Boundary (P1-2, P2-5, R7 & R11)
CREATE OR REPLACE FUNCTION private_auth.reserve_email_send(
    p_normalized_email TEXT,
    p_purpose private_auth.challenge_purpose
) RETURNS TABLE(allowed BOOLEAN, send_id UUID, retry_after_seconds INT, reason TEXT) AS $$
DECLARE
    v_recent_count INT;
    v_new_id UUID;
    v_last_send TIMESTAMPTZ;
    v_cooldown_until TIMESTAMPTZ;
    v_now TIMESTAMPTZ;
BEGIN
    -- Tier 1: Identity Advisory Lock
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || p_normalized_email));

    -- Transactionally initialize cooldown ledger row if absent (P1-2)
    INSERT INTO private_auth.challenge_cooldown_ledger (
        normalized_email, purpose, consecutive_failed_attempts, cooldown_until, last_failed_at, updated_at
    ) VALUES (
        p_normalized_email, p_purpose, 0, NULL, NULL, clock_timestamp()
    ) ON CONFLICT (normalized_email, purpose) DO NOTHING;

    -- Tier 2: Acquire pessimistic row lock on the cooldown ledger (PRRT_kwDOVtCmZc656o5Q)
    SELECT cooldown_until INTO v_cooldown_until
    FROM private_auth.challenge_cooldown_ledger
    WHERE normalized_email = p_normalized_email AND purpose = p_purpose
    FOR UPDATE;

    -- Post-Lock Timestamp Evaluation (R11 — PRRT_kwDOVtCmZc66GwiI)
    v_now := clock_timestamp();

    -- Check active cooldown for this purpose under lock (boundary: v_now < v_cooldown_until)
    IF v_cooldown_until IS NOT NULL AND v_now < v_cooldown_until THEN
        RETURN QUERY SELECT FALSE, NULL::UUID,
            GREATEST(1, EXTRACT(EPOCH FROM (v_cooldown_until - v_now))::INT),
            'cooldown_active'::TEXT;
        RETURN;
    END IF;

    -- Atomic Cooldown Rollover: If prior cooldown expired (v_now >= v_cooldown_until), reset failure budget (R5, R11)
    IF v_cooldown_until IS NOT NULL AND v_now >= v_cooldown_until THEN
        UPDATE private_auth.challenge_cooldown_ledger
        SET consecutive_failed_attempts = 0,
            cooldown_until = NULL,
            last_failed_at = NULL,
            updated_at = v_now
        WHERE normalized_email = p_normalized_email AND purpose = p_purpose;
    END IF;

    -- Tier 4: Check minimum 60-second interval across both purposes (P2-5 & R7)
    SELECT created_at INTO v_last_send
    FROM private_auth.email_send_log
    WHERE normalized_email = p_normalized_email
      AND created_at > (v_now - INTERVAL '60 seconds')
      AND status IN ('reserved', 'sent')
    ORDER BY created_at DESC
    LIMIT 1;

    IF FOUND THEN
        RETURN QUERY SELECT FALSE, NULL::UUID,
            GREATEST(1, EXTRACT(EPOCH FROM (v_last_send + INTERVAL '60 seconds' - v_now))::INT),
            'interval_active'::TEXT;
        RETURN;
    END IF;

    -- Check rolling 1-hour window (max 5 sends across both purposes) (P2-5)
    SELECT COUNT(*) INTO v_recent_count
    FROM private_auth.email_send_log
    WHERE normalized_email = p_normalized_email
      AND created_at >= (v_now - INTERVAL '1 hour')
      AND status IN ('reserved', 'sent');

    IF v_recent_count >= 5 THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, 3600, 'hourly_quota_exceeded'::TEXT;
        RETURN;
    END IF;

    -- Atomically reserve quota
    v_new_id := gen_random_uuid();
    INSERT INTO private_auth.email_send_log (id, normalized_email, purpose, status, created_at)
    VALUES (v_new_id, p_normalized_email, p_purpose, 'reserved', v_now);

    RETURN QUERY SELECT TRUE, v_new_id, 0, 'reserved'::TEXT;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- B2 offline prototype: quota reservation, supersession and challenge insertion
-- execute in one PostgreSQL transaction. Email dispatch occurs only after commit.
CREATE OR REPLACE FUNCTION private_auth.issue_otp_challenge(
    p_normalized_email TEXT,
    p_purpose private_auth.challenge_purpose,
    p_raw_code TEXT,
    p_server_pepper TEXT
) RETURNS TABLE (allowed BOOLEAN, challenge_id UUID, send_id UUID, reason TEXT) AS $$
DECLARE
    v_reserved RECORD;
    v_challenge_id UUID;
    v_stage private_auth.lifecycle_stage;
    v_lifecycle_user_id UUID;
    v_auth_user_id UUID;
    v_auth_password TEXT;
    v_now TIMESTAMPTZ;
BEGIN
    IF p_normalized_email IS NULL OR p_normalized_email = '' OR
       p_normalized_email != lower(trim(p_normalized_email)) OR
       p_raw_code IS NULL OR p_raw_code !~ '^[0-9]{6}$' OR
       p_server_pepper IS NULL OR p_server_pepper !~ '^[A-Za-z0-9_-]{32,}$' THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::UUID, 'invalid_input'::TEXT;
        RETURN;
    END IF;

    -- Preserve lock order: identity, quota/cooldown, then lifecycle.
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || p_normalized_email));
    SELECT * INTO v_reserved
    FROM private_auth.reserve_email_send(p_normalized_email, p_purpose);
    IF NOT v_reserved.allowed THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::UUID, v_reserved.reason;
        RETURN;
    END IF;

    SELECT user_id, lifecycle_stage INTO v_lifecycle_user_id, v_stage
    FROM private_auth.identity_lifecycle
    WHERE normalized_email = p_normalized_email FOR UPDATE;
    SELECT id, encrypted_password INTO v_auth_user_id, v_auth_password
    FROM auth.users WHERE lower(trim(email)) = p_normalized_email LIMIT 1;

    IF (p_purpose = 'signup_initial_password' AND
        (v_stage IN ('enrolled_password_complete', 'enrollment_pending', 'quarantined_indeterminate') OR
         (v_auth_user_id IS NOT NULL AND v_stage IS NULL) OR
         (v_lifecycle_user_id IS NOT NULL AND v_auth_user_id IS DISTINCT FROM v_lifecycle_user_id))) OR
       (p_purpose = 'recovery_password_reset' AND
         (v_auth_user_id IS NULL OR v_auth_password IS NULL OR v_auth_password = '' OR
          EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_auth_user_id AND
            (u.email_confirmed_at IS NULL OR u.raw_app_meta_data ->> 'b2_provisional' = 'true')) OR
         (v_stage IS NOT NULL AND v_stage != 'enrolled_password_complete') OR
         (v_lifecycle_user_id IS NOT NULL AND v_auth_user_id IS DISTINCT FROM v_lifecycle_user_id))) THEN
        -- Release the reservation: ineligible requests must not consume the
        -- shared send quota needed for an eligible recovery or signup.
        UPDATE private_auth.email_send_log
        SET status = 'failed'
        WHERE id = v_reserved.send_id AND status = 'reserved';
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::UUID, 'ineligible'::TEXT;
        RETURN;
    END IF;

    v_now := clock_timestamp();
    v_challenge_id := gen_random_uuid();
    UPDATE private_auth.auth_challenges
    SET status = 'superseded'
    WHERE normalized_email = p_normalized_email
      AND purpose = p_purpose AND status = 'issued';
    INSERT INTO private_auth.auth_challenges
      (challenge_id, normalized_email, purpose, status, code_hash, issued_at, expires_at)
    VALUES
      (v_challenge_id, p_normalized_email, p_purpose, 'issued',
       encode(extensions.hmac((v_challenge_id::TEXT || ':' || p_raw_code)::bytea,
              p_server_pepper::bytea, 'sha256'), 'hex'),
       v_now, v_now + INTERVAL '10 minutes');
    RETURN QUERY SELECT TRUE, v_challenge_id, v_reserved.send_id, 'reserved'::TEXT;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Trusted readback for the offline gateway; private tables remain ungranted.
CREATE OR REPLACE FUNCTION private_auth.read_identity_lifecycle(p_normalized_email TEXT)
RETURNS TABLE (user_id UUID, lifecycle_stage private_auth.lifecycle_stage) AS $$
    SELECT l.user_id, l.lifecycle_stage
    FROM private_auth.identity_lifecycle l
    WHERE l.normalized_email = p_normalized_email
$$ LANGUAGE sql SECURITY DEFINER SET search_path = '';

CREATE OR REPLACE FUNCTION private_auth.resolve_provisioning_grant(
    p_normalized_email TEXT,
    p_purpose private_auth.challenge_purpose,
    p_grant_id UUID
) RETURNS TABLE (challenge_id UUID, user_id UUID) AS $$
    SELECT c.challenge_id, c.user_id
    FROM private_auth.auth_challenges c
    WHERE c.normalized_email = p_normalized_email
      AND c.purpose = p_purpose
      AND c.provisioning_grant_id = p_grant_id
      AND c.status = 'pending_provisioning'
      AND clock_timestamp() < c.grant_expires_at
$$ LANGUAGE sql SECURITY DEFINER SET search_path = '';

CREATE OR REPLACE FUNCTION private_auth.mark_email_dispatch(
    p_send_id UUID,
    p_status TEXT
) RETURNS BOOLEAN AS $$
DECLARE v_updated INT;
BEGIN
    IF p_status IS NULL OR p_status NOT IN ('sent', 'failed') THEN RETURN FALSE; END IF;
    UPDATE private_auth.email_send_log
    SET status = p_status
    WHERE id = p_send_id AND status = 'reserved';
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated = 1;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Unified Challenge Verification, Cooldown Guard & Provisional Identity Reuse (P1 Hardened & R7–R11)
-- Fixed-length, full-byte-work comparison for the two internal 32-byte HMACs.
-- PL/pgSQL/runtime scheduling still requires measured timing review.
CREATE OR REPLACE FUNCTION private_auth.fixed_length_digest_equal(p_left BYTEA, p_right BYTEA)
RETURNS BOOLEAN AS $$
DECLARE
    v_difference INT := 0;
    v_index INT;
BEGIN
    IF octet_length(p_left) != 32 OR octet_length(p_right) != 32 THEN RETURN FALSE; END IF;
    FOR v_index IN 0..31 LOOP
        v_difference := v_difference | (get_byte(p_left, v_index) # get_byte(p_right, v_index));
    END LOOP;
    RETURN v_difference = 0;
END;
$$ LANGUAGE plpgsql VOLATILE STRICT SECURITY INVOKER SET search_path = '';
REVOKE ALL ON FUNCTION private_auth.fixed_length_digest_equal(BYTEA, BYTEA)
FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private_auth.verify_otp_challenge(
    p_challenge_id UUID,
    p_normalized_email TEXT,
    p_purpose private_auth.challenge_purpose,
    p_raw_code TEXT,
    p_server_pepper TEXT
) RETURNS TABLE (
    status TEXT,
    user_id UUID,
    provisioning_grant_id UUID,
    grant_expires_at TIMESTAMPTZ,
    remaining_attempts INT,
    cooldown_until TIMESTAMPTZ,
    retry_after_seconds INT
) AS $$
DECLARE
    v_cooldown private_auth.challenge_cooldown_ledger%ROWTYPE;
    v_challenge private_auth.auth_challenges%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_computed_hash BYTEA;
    v_is_valid BOOLEAN := FALSE;
    v_new_grant UUID;
    v_grant_exp TIMESTAMPTZ;
    v_bound_user_id UUID;
    v_existing_user_id UUID;
    v_existing_stage private_auth.lifecycle_stage;
    v_auth_user_id UUID;
    v_auth_pwd TEXT;
BEGIN
    -- Tier 1: Identity Advisory Lock
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || p_normalized_email));

    -- Tier 2: Authoritative Cooldown Row Lock (serializes valid and invalid attempts)
    -- Ensure cooldown ledger row exists idempotently
    INSERT INTO private_auth.challenge_cooldown_ledger (
        normalized_email, purpose, consecutive_failed_attempts, cooldown_until, last_failed_at, updated_at
    ) VALUES (
        p_normalized_email, p_purpose, 0, NULL, NULL, clock_timestamp()
    ) ON CONFLICT (normalized_email, purpose) DO NOTHING;

    SELECT * INTO v_cooldown
    FROM private_auth.challenge_cooldown_ledger
    WHERE normalized_email = p_normalized_email AND purpose = p_purpose
    FOR UPDATE;

    -- Tier 3: Challenge Row Lock
    SELECT * INTO v_challenge
    FROM private_auth.auth_challenges AS c
    WHERE c.normalized_email = p_normalized_email
      AND c.purpose = p_purpose
      AND (p_challenge_id IS NULL OR c.challenge_id = p_challenge_id)
      AND (p_challenge_id IS NOT NULL OR c.status = 'issued')
    ORDER BY c.issued_at DESC, c.id DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            'challenge_not_found'::TEXT,
            NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
            GREATEST(0, 5 - v_cooldown.consecutive_failed_attempts),
            v_cooldown.cooldown_until, 0;
        RETURN;
    END IF;

    -- CRITICAL R11 FIX: Compute fresh database timestamp AFTER acquiring Tier 1, Tier 2, and Tier 3 locks
    v_now := clock_timestamp();

    -- Strict Lockout Check: If cooldown is active, fail closed with zero challenge mutation
    -- Boundary: v_now < cooldown_until is active; v_now >= cooldown_until is expired
    IF v_cooldown.cooldown_until IS NOT NULL AND v_now < v_cooldown.cooldown_until THEN
        RETURN QUERY SELECT
            'cooldown_active'::TEXT,
            NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
            0, v_cooldown.cooldown_until,
            GREATEST(1, EXTRACT(EPOCH FROM (v_cooldown.cooldown_until - v_now))::INT);
        RETURN;
    END IF;

    -- Cooldown Rollover: If prior cooldown expired (v_now >= cooldown_until), reset failure budget (R5)
    IF v_cooldown.cooldown_until IS NOT NULL AND v_now >= v_cooldown.cooldown_until THEN
        UPDATE private_auth.challenge_cooldown_ledger
        SET consecutive_failed_attempts = 0,
            cooldown_until = NULL,
            last_failed_at = NULL,
            updated_at = v_now
        WHERE normalized_email = p_normalized_email AND purpose = p_purpose
        RETURNING * INTO v_cooldown;
    END IF;

    IF v_challenge.status != 'issued' OR v_challenge.consumed_at IS NOT NULL THEN
        RETURN QUERY SELECT
            'already_consumed'::TEXT,
            NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
            GREATEST(0, 5 - v_cooldown.consecutive_failed_attempts),
            v_cooldown.cooldown_until, 0;
        RETURN;
    END IF;

    -- Expiry Check: OTP is valid ONLY while v_now < expires_at. At v_now >= expires_at, fail closed!
    IF v_now >= v_challenge.expires_at THEN
        RETURN QUERY SELECT
            'challenge_expired'::TEXT,
            NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
            GREATEST(0, 5 - v_cooldown.consecutive_failed_attempts),
            v_cooldown.cooldown_until, 0;
        RETURN;
    END IF;

    -- Compare every byte of the fixed-length HMAC; do not use text equality.
    v_computed_hash := extensions.hmac((v_challenge.challenge_id::TEXT || ':' || p_raw_code)::bytea,
                                       p_server_pepper::bytea, 'sha256');
    v_is_valid := private_auth.fixed_length_digest_equal(
        decode(v_challenge.code_hash, 'hex'), v_computed_hash);

    IF v_is_valid THEN
        -- Recheck cooldown state immediately before committing redemption
        IF v_cooldown.cooldown_until IS NOT NULL AND v_now < v_cooldown.cooldown_until THEN
            RETURN QUERY SELECT
                'cooldown_active'::TEXT,
                NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
                0, v_cooldown.cooldown_until,
                GREATEST(1, EXTRACT(EPOCH FROM (v_cooldown.cooldown_until - v_now))::INT);
            RETURN;
        END IF;

        -- Transition challenge to pending_provisioning
        v_new_grant := gen_random_uuid();
        v_grant_exp := v_now + INTERVAL '5 minutes';
        v_bound_user_id := v_challenge.user_id;

        -- Provisional Identity Lookup & Reuse / Existing Enrolled Identity Binding (R11)
        IF v_bound_user_id IS NULL THEN
            SELECT l.user_id, l.lifecycle_stage INTO v_existing_user_id, v_existing_stage
            FROM private_auth.identity_lifecycle l
            WHERE l.normalized_email = p_normalized_email;

            IF FOUND THEN
                v_bound_user_id := v_existing_user_id;
                UPDATE private_auth.auth_challenges
                SET user_id = v_existing_user_id
                WHERE id = v_challenge.id;
            ELSE
                -- Check auth.users for existing account
                SELECT u.id, u.encrypted_password INTO v_auth_user_id, v_auth_pwd
                FROM auth.users u
                WHERE lower(trim(u.email)) = p_normalized_email
                LIMIT 1;

                IF FOUND THEN
                    IF v_auth_pwd IS NOT NULL AND v_auth_pwd <> '' AND
                       EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_auth_user_id
                         AND u.email_confirmed_at IS NOT NULL
                         AND u.raw_app_meta_data ->> 'b2_provisional' IS DISTINCT FROM 'true') THEN
                        -- Populate identity_lifecycle with enrolled_password_complete
                        INSERT INTO private_auth.identity_lifecycle (
                            user_id, normalized_email, lifecycle_stage, enrolled_at
                        ) VALUES (
                            v_auth_user_id, p_normalized_email, 'enrolled_password_complete', v_now
                        ) ON CONFLICT (user_id) DO UPDATE
                          SET lifecycle_stage = 'enrolled_password_complete', updated_at = v_now;

                        v_bound_user_id := v_auth_user_id;
                        UPDATE private_auth.auth_challenges
                        SET user_id = v_auth_user_id
                        WHERE id = v_challenge.id;
                    END IF;
                END IF;
            END IF;
        END IF;

        UPDATE private_auth.auth_challenges
        SET status = 'pending_provisioning',
            verified_at = v_now,
            provisioning_grant_id = v_new_grant,
            grant_expires_at = v_grant_exp
        WHERE id = v_challenge.id;

        -- Reset cooldown ledger on successful verification
        UPDATE private_auth.challenge_cooldown_ledger
        SET consecutive_failed_attempts = 0,
            cooldown_until = NULL,
            last_failed_at = NULL,
            updated_at = v_now
        WHERE normalized_email = p_normalized_email AND purpose = p_purpose;

        RETURN QUERY SELECT
            'verified'::TEXT,
            v_bound_user_id,
            v_new_grant,
            v_grant_exp,
            5,
            NULL::TIMESTAMPTZ,
            0;
        RETURN;
    ELSE
        -- Invalid Code: Execute failure state machine under held Tier 2 row lock
        IF v_cooldown.consecutive_failed_attempts + 1 >= 5 THEN
            -- 5th failure: activate fixed 15-minute cooldown
            UPDATE private_auth.challenge_cooldown_ledger
            SET consecutive_failed_attempts = v_cooldown.consecutive_failed_attempts + 1,
                cooldown_until = v_now + INTERVAL '15 minutes',
                last_failed_at = v_now,
                updated_at = v_now
            WHERE normalized_email = p_normalized_email AND purpose = p_purpose
            RETURNING * INTO v_cooldown;

            RETURN QUERY SELECT
                'fifth_failure_activated_cooldown'::TEXT,
                NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
                0,
                v_cooldown.cooldown_until,
                900;
            RETURN;
        ELSE
            -- Failures 1-4: increment counter
            UPDATE private_auth.challenge_cooldown_ledger
            SET consecutive_failed_attempts = v_cooldown.consecutive_failed_attempts + 1,
                cooldown_until = NULL,
                last_failed_at = v_now,
                updated_at = v_now
            WHERE normalized_email = p_normalized_email AND purpose = p_purpose
            RETURNING * INTO v_cooldown;

            RETURN QUERY SELECT
                'invalid_code'::TEXT,
                NULL::UUID, NULL::UUID, NULL::TIMESTAMPTZ,
                GREATEST(0, 5 - v_cooldown.consecutive_failed_attempts),
                NULL::TIMESTAMPTZ,
                0;
            RETURN;
        END IF;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Provisional Creation Reservation Helper (R11–R12 Hardened — H3, H4, H5)
CREATE OR REPLACE FUNCTION private_auth.reserve_provisional_creation(
    p_challenge_id UUID,
    p_provisioning_grant_id UUID,
    p_normalized_email TEXT,
    p_worker_lease_id UUID,
    p_idempotency_payload_hash TEXT
) RETURNS TABLE (
    allowed BOOLEAN,
    operation_id UUID,
    conflict_code TEXT
) AS $$
DECLARE
    v_challenge RECORD;
    v_lifecycle RECORD;
    v_active_op RECORD;
    v_now TIMESTAMPTZ;
    v_op_id UUID;
BEGIN
    -- Tier 1: Identity Advisory Lock
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || p_normalized_email));

    -- Tier 3: Challenge Row Lock with strict email and signup purpose check (H3 — PRRT_kwDOVtCmZc66HSzi)
    SELECT * INTO v_challenge
    FROM private_auth.auth_challenges
    WHERE challenge_id = p_challenge_id
      AND normalized_email = p_normalized_email
      AND purpose = 'signup_initial_password'::private_auth.challenge_purpose
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, 'challenge_not_found'::TEXT;
        RETURN;
    END IF;

    -- Post-Lock Timestamp Evaluation (R11/R12)
    v_now := clock_timestamp();

    IF v_challenge.status != 'pending_provisioning' THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, 'invalid_challenge_status'::TEXT;
        RETURN;
    END IF;

    IF v_challenge.provisioning_grant_id IS NULL OR v_challenge.provisioning_grant_id != p_provisioning_grant_id THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, 'grant_mismatch'::TEXT;
        RETURN;
    END IF;

    -- Boundary: v_now < grant_expires_at is valid; v_now >= grant_expires_at is expired
    IF v_challenge.grant_expires_at IS NULL OR v_now >= v_challenge.grant_expires_at THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, 'grant_expired'::TEXT;
        RETURN;
    END IF;

    -- Tier 4: Check identity_lifecycle under lock and fail closed on ALL non-eligible stages (H4 — PRRT_kwDOVtCmZc66HSzq)
    SELECT * INTO v_lifecycle
    FROM private_auth.identity_lifecycle
    WHERE normalized_email = p_normalized_email
    FOR UPDATE;

    IF FOUND THEN
        IF v_lifecycle.lifecycle_stage = 'enrolled_password_complete' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, 'account_already_enrolled'::TEXT;
            RETURN;
        ELSIF v_lifecycle.lifecycle_stage = 'quarantined_indeterminate' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, 'identity_quarantined'::TEXT;
            RETURN;
        ELSIF v_lifecycle.lifecycle_stage = 'enrollment_pending' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, 'enrollment_in_progress'::TEXT;
            RETURN;
        ELSIF v_lifecycle.lifecycle_stage = 'provisional_created' THEN
            -- Already exists as provisional; reuse it directly
            UPDATE private_auth.auth_challenges
            SET user_id = v_lifecycle.user_id
            WHERE id = v_challenge.id;

            RETURN QUERY SELECT FALSE, NULL::UUID, 'provisional_already_exists'::TEXT;
            RETURN;
        ELSE
            -- Fail-closed on any unrecognized lifecycle stage
            RETURN QUERY SELECT FALSE, NULL::UUID, 'invalid_lifecycle_stage'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- Check active or quarantined creation lease in admin_operation_ledger (H5 — PRRT_kwDOVtCmZc66HSzv)
    SELECT * INTO v_active_op
    FROM private_auth.admin_operation_ledger
    WHERE normalized_email = p_normalized_email
      AND operation_type = 'create_provisional_user'
      AND status IN ('claimed', 'executing', 'reconciling', 'quarantined_indeterminate')
    ORDER BY created_at DESC
    LIMIT 1;

    IF FOUND THEN
        IF v_active_op.status = 'quarantined_indeterminate' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, 'creation_quarantined_indeterminate'::TEXT;
            RETURN;
        ELSE
            RETURN QUERY SELECT FALSE, NULL::UUID, 'creation_already_reserved'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- Tier 6: Insert executing creation lease
    BEGIN
        INSERT INTO private_auth.admin_operation_ledger (
            challenge_id, normalized_email, target_user_id, operation_type,
            status, worker_lease_id, lease_expires_at, fencing_token, idempotency_payload_hash
        ) VALUES (
            p_challenge_id, p_normalized_email, NULL, 'create_provisional_user',
            'executing', p_worker_lease_id, v_now + INTERVAL '30 seconds', 1, p_idempotency_payload_hash
        ) RETURNING admin_operation_ledger.operation_id INTO v_op_id;

        RETURN QUERY SELECT TRUE, v_op_id, NULL::TEXT;
        RETURN;
    EXCEPTION WHEN unique_violation THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, 'creation_already_reserved'::TEXT;
        RETURN;
    END;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Provisional Creation Completion Helper (R11–R12 Hardened — H2, H6, M2, im-tio P1)
CREATE OR REPLACE FUNCTION private_auth.complete_provisional_creation(
    p_operation_id UUID,
    p_worker_lease_id UUID,
    p_target_user_id UUID
) RETURNS TABLE (
    completed BOOLEAN,
    conflict_code TEXT
) AS $$
DECLARE
    v_op_meta RECORD;
    v_op RECORD;
    v_challenge RECORD;
    v_challenge_found BOOLEAN := FALSE;
    v_lifecycle RECORD;
    v_auth_email TEXT;
    v_auth_password TEXT;
    v_auth_confirmed TIMESTAMPTZ;
    v_auth_metadata JSONB;
    v_provisional_digest TEXT;
    v_now TIMESTAMPTZ;
BEGIN
    -- Step 1: Pre-read operation metadata without row lock to resolve identity for Tier 1 Advisory Lock
    SELECT normalized_email, challenge_id, operation_type
    INTO v_op_meta
    FROM private_auth.admin_operation_ledger
    WHERE operation_id = p_operation_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, 'operation_not_found'::TEXT;
        RETURN;
    END IF;

    -- Authorize operation_type (im-tio P1 — PRRT_kwDOVtCmZc66Hbdq)
    IF v_op_meta.operation_type != 'create_provisional_user'::private_auth.operation_type THEN
        RETURN QUERY SELECT FALSE, 'invalid_operation_type'::TEXT;
        RETURN;
    END IF;

    -- Step 2: Acquire locks in strict Global Lock Hierarchy order (M2 — PRRT_kwDOVtCmZc66HSz_)
    -- Tier 1: Identity Advisory Lock on normalized_email
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || v_op_meta.normalized_email));

    -- Tier 3: Challenge Row Lock (Inspect existence under lock; do NOT mutate if purged — R16: PRRT_kwDOVtCmZc66T3N9)
    SELECT * INTO v_challenge
    FROM private_auth.auth_challenges
    WHERE challenge_id = v_op_meta.challenge_id
    FOR UPDATE;

    v_challenge_found := FOUND;

    -- Tier 4: Identity Lifecycle Row Lock (Option A: Single authoritative email-owner lock — R14: PRRT_kwDOVtCmZc66JKK9)
    -- Under held Tier 1 normalized_email advisory lock, lock ONLY the lifecycle record for this email.
    -- Never lock an unrelated lifecycle record by target_user_id, eliminating circular wait deadlocks.
    SELECT * INTO v_lifecycle
    FROM private_auth.identity_lifecycle
    WHERE normalized_email = v_op_meta.normalized_email
    FOR UPDATE;

    -- Tier 6: Admin Operation Ledger Row Lock
    SELECT * INTO v_op
    FROM private_auth.admin_operation_ledger
    WHERE operation_id = p_operation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, 'operation_not_found'::TEXT;
        RETURN;
    END IF;

    -- Step 3: Immutable Terminal / Existing State Check (R15/R16 — PRRT_kwDOVtCmZc66T3N9, PRRT_kwDOVtCmZc66TaVm)
    -- Completed operations are 100% immutable: missing challenges after cleanup can NEVER demote completed operations.
    IF v_op.status = 'completed' THEN
        RETURN QUERY SELECT FALSE, 'operation_already_completed'::TEXT;
        RETURN;
    ELSIF v_op.status = 'quarantined_indeterminate' THEN
        RETURN QUERY SELECT FALSE, 'operation_quarantined'::TEXT;
        RETURN;
    END IF;

    -- Step 4: Post-Lock Timestamp Evaluation (M2 — PRRT_kwDOVtCmZc66HSz_)
    v_now := clock_timestamp();

    -- Validate active executing worker lease ownership and lease expiry post-lock
    IF v_op.worker_lease_id != p_worker_lease_id OR v_op.status != 'executing' THEN
        RETURN QUERY SELECT FALSE, 'invalid_lease_state'::TEXT;
        RETURN;
    END IF;

    IF v_now >= v_op.lease_expires_at THEN
        RETURN QUERY SELECT FALSE, 'lease_expired'::TEXT;
        RETURN;
    END IF;

    -- Step 5: Challenge Evidence Check for Active Executing Operation (R16: PRRT_kwDOVtCmZc66T3N9)
    -- If an actively executing operation lost its challenge in-flight, quarantine it safely with conditional guard.
    IF NOT v_challenge_found THEN
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate',
            error_log = 'challenge_not_found',
            completed_at = v_now
        WHERE operation_id = p_operation_id
          AND status = 'executing'
          AND worker_lease_id = p_worker_lease_id;

        RETURN QUERY SELECT FALSE, 'challenge_not_found'::TEXT;
        RETURN;
    END IF;

    -- Step 6: Post-Create Strict Quarantine Principle (R15: PRRT_kwDOVtCmZc66TaVc)
    -- Once outbound admin.createUser has been invoked, validation failures MUST NOT release the creation fence.
    -- All post-create failure branches transition to quarantined_indeterminate with conditional executing guard.

    -- Authorize Challenge Purpose & Status (im-tio P1 — PRRT_kwDOVtCmZc66Hbdq)
    IF v_challenge.purpose != 'signup_initial_password'::private_auth.challenge_purpose
       OR v_challenge.status != 'pending_provisioning'::private_auth.challenge_status THEN
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate',
            error_log = 'invalid_challenge_purpose_or_status',
            completed_at = v_now
        WHERE operation_id = p_operation_id
          AND status = 'executing'
          AND worker_lease_id = p_worker_lease_id;

        RETURN QUERY SELECT FALSE, 'invalid_challenge_purpose_or_status'::TEXT;
        RETURN;
    END IF;

    -- Verify target user exists in auth.users and matches normalized email (im-tio P1 — PRRT_kwDOVtCmZc66Hbdq)
    SELECT lower(trim(email)), encrypted_password, email_confirmed_at, raw_app_meta_data
    INTO v_auth_email, v_auth_password, v_auth_confirmed, v_auth_metadata
    FROM auth.users
    WHERE id = p_target_user_id;

    IF NOT FOUND THEN
        -- Indeterminate conflict: GoTrue API claimed user creation, but row not visible in auth.users.
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate',
            error_log = 'target_user_not_found',
            completed_at = v_now
        WHERE operation_id = p_operation_id
          AND status = 'executing'
          AND worker_lease_id = p_worker_lease_id;

        RETURN QUERY SELECT FALSE, 'target_user_not_found'::TEXT;
        RETURN;
    END IF;

    IF v_auth_email != v_op.normalized_email THEN
        -- Post-create mismatch: Target user exists in auth.users but belongs to a DIFFERENT email!
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate',
            error_log = 'target_user_email_mismatch',
            completed_at = v_now
        WHERE operation_id = p_operation_id
          AND status = 'executing'
          AND worker_lease_id = p_worker_lease_id;

        RETURN QUERY SELECT FALSE, 'target_user_email_mismatch'::TEXT;
        RETURN;
    END IF;

    -- GoTrue Admin create supplies an inaccessible random password even when
    -- no password was requested. Bind that exact provisional hash to the
    -- verified operation, so a later out-of-band change cannot be enrolled.
    IF v_auth_password IS NULL OR v_auth_password = '' OR
       v_auth_confirmed IS NOT NULL OR
       v_auth_metadata ->> 'b2_provisional' IS DISTINCT FROM 'true' OR
       v_auth_metadata ->> 'b2_operation_id' IS DISTINCT FROM p_operation_id::TEXT THEN
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate',
            error_log = 'provisional_provider_state_mismatch', completed_at = v_now
        WHERE operation_id = p_operation_id AND status = 'executing'
          AND worker_lease_id = p_worker_lease_id;
        RETURN QUERY SELECT FALSE, 'provisional_provider_state_mismatch'::TEXT;
        RETURN;
    END IF;
    v_provisional_digest := encode(sha256(convert_to(v_auth_password, 'UTF8')), 'hex');

    -- Evaluate identity_lifecycle for normalized_email
    IF v_lifecycle.user_id IS NOT NULL THEN
        -- Case 1A: Email already enrolled with completed password
        IF v_lifecycle.lifecycle_stage = 'enrolled_password_complete' THEN
            UPDATE private_auth.admin_operation_ledger
            SET status = 'quarantined_indeterminate',
                error_log = 'account_already_enrolled',
                completed_at = v_now
            WHERE operation_id = p_operation_id
              AND status = 'executing'
              AND worker_lease_id = p_worker_lease_id;

            RETURN QUERY SELECT FALSE, 'account_already_enrolled'::TEXT;
            RETURN;
        -- Case 1B: Email already quarantined indeterminate
        ELSIF v_lifecycle.lifecycle_stage = 'quarantined_indeterminate' THEN
            UPDATE private_auth.admin_operation_ledger
            SET status = 'quarantined_indeterminate',
                error_log = 'identity_quarantined',
                completed_at = v_now
            WHERE operation_id = p_operation_id
              AND status = 'executing'
              AND worker_lease_id = p_worker_lease_id;

            RETURN QUERY SELECT FALSE, 'identity_quarantined'::TEXT;
            RETURN;
        -- Case 1C: Enrollment pending in progress
        ELSIF v_lifecycle.lifecycle_stage = 'enrollment_pending' THEN
            UPDATE private_auth.admin_operation_ledger
            SET status = 'quarantined_indeterminate',
                error_log = 'enrollment_in_progress',
                completed_at = v_now
            WHERE operation_id = p_operation_id
              AND status = 'executing'
              AND worker_lease_id = p_worker_lease_id;

            RETURN QUERY SELECT FALSE, 'enrollment_in_progress'::TEXT;
            RETURN;
        -- Case 1D: Email is provisional_created
        ELSIF v_lifecycle.lifecycle_stage = 'provisional_created' THEN
            IF v_lifecycle.user_id != p_target_user_id THEN
                -- Indeterminate collision: Email already provisionally bound to a different UUID!
                UPDATE private_auth.identity_lifecycle
                SET lifecycle_stage = 'quarantined_indeterminate',
                    quarantined_at = v_now,
                    quarantine_reason = 'email_bound_to_different_provisional_user',
                    updated_at = v_now
                WHERE normalized_email = v_op_meta.normalized_email;

                UPDATE private_auth.admin_operation_ledger
                SET status = 'quarantined_indeterminate',
                    error_log = 'email_already_bound_to_different_user',
                    completed_at = v_now
                WHERE operation_id = p_operation_id
                  AND status = 'executing'
                  AND worker_lease_id = p_worker_lease_id;

                RETURN QUERY SELECT FALSE, 'email_already_bound_to_different_user'::TEXT;
                RETURN;
            ELSE
                -- Resumed completion: Same email and same user_id under active executing lease
                UPDATE private_auth.identity_lifecycle
                SET last_challenge_id = v_op.challenge_id,
                    last_operation_id = p_operation_id,
                    updated_at = v_now
                WHERE user_id = p_target_user_id
                  AND provisional_password_digest = v_provisional_digest;
                IF NOT FOUND THEN
                    UPDATE private_auth.admin_operation_ledger
                    SET status = 'quarantined_indeterminate',
                        error_log = 'provisional_password_changed', completed_at = v_now
                    WHERE operation_id = p_operation_id AND status = 'executing'
                      AND worker_lease_id = p_worker_lease_id;
                    RETURN QUERY SELECT FALSE, 'provisional_password_changed'::TEXT;
                    RETURN;
                END IF;

                UPDATE private_auth.auth_challenges
                SET user_id = p_target_user_id
                WHERE challenge_id = v_op.challenge_id;

                UPDATE private_auth.admin_operation_ledger
                SET status = 'completed',
                    target_user_id = p_target_user_id,
                    completed_at = v_now
                WHERE operation_id = p_operation_id
                  AND status = 'executing'
                  AND worker_lease_id = p_worker_lease_id;

                RETURN QUERY SELECT TRUE, NULL::TEXT;
                RETURN;
            END IF;
        ELSE
            -- Unknown lifecycle stage fail-closed
            UPDATE private_auth.admin_operation_ledger
            SET status = 'quarantined_indeterminate',
                error_log = 'invalid_lifecycle_stage',
                completed_at = v_now
            WHERE operation_id = p_operation_id
              AND status = 'executing'
              AND worker_lease_id = p_worker_lease_id;

            RETURN QUERY SELECT FALSE, 'invalid_lifecycle_stage'::TEXT;
            RETURN;
        END IF;
    ELSE
        -- Case 2: Fresh provisional signup identity
        BEGIN
            INSERT INTO private_auth.identity_lifecycle (
                user_id, normalized_email, lifecycle_stage, provisional_password_digest,
                provisional_created_at, last_challenge_id, last_operation_id
            ) VALUES (
                p_target_user_id, v_op.normalized_email, 'provisional_created', v_provisional_digest,
                v_now, v_op.challenge_id, p_operation_id
            );
        EXCEPTION WHEN unique_violation THEN
            -- Target user_id is already registered in identity_lifecycle under a different email!
            UPDATE private_auth.admin_operation_ledger
            SET status = 'quarantined_indeterminate',
                error_log = 'user_id_already_bound_to_different_email',
                completed_at = v_now
            WHERE operation_id = p_operation_id
              AND status = 'executing'
              AND worker_lease_id = p_worker_lease_id;

            RETURN QUERY SELECT FALSE, 'user_id_already_bound_to_different_email'::TEXT;
            RETURN;
        END;

        -- Link challenge to target user
        UPDATE private_auth.auth_challenges
        SET user_id = p_target_user_id
        WHERE challenge_id = v_op.challenge_id;

        -- Complete ledger record
        UPDATE private_auth.admin_operation_ledger
        SET status = 'completed',
            target_user_id = p_target_user_id,
            completed_at = v_now
        WHERE operation_id = p_operation_id
          AND status = 'executing'
          AND worker_lease_id = p_worker_lease_id;

        RETURN QUERY SELECT TRUE, NULL::TEXT;
        RETURN;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Authoritative Claim Helper with Strict Identity, Purpose & Recovery Lifecycle Guard (R7, R9, R10, R11 & R12 — M1)
CREATE OR REPLACE FUNCTION private_auth.claim_admin_operation(
    p_challenge_id UUID,
    p_provisioning_grant_id UUID,
    p_normalized_email TEXT,
    p_target_user_id UUID,
    p_operation_type private_auth.operation_type,
    p_worker_lease_id UUID,
    p_idempotency_payload_hash TEXT
) RETURNS TABLE (
    claimed BOOLEAN,
    operation_id UUID,
    fencing_token BIGINT,
    target_user_id UUID,
    operation_type private_auth.operation_type,
    conflict_code TEXT
) AS $$
DECLARE
    v_op_id UUID;
    v_token BIGINT;
    v_err_constraint TEXT;
    v_challenge RECORD;
    v_lifecycle RECORD;
    v_expected_op private_auth.operation_type;
    v_bound_user_id UUID;
    v_auth_user_email TEXT;
    v_auth_user_pwd TEXT;
    v_now TIMESTAMPTZ;
BEGIN
    -- Tier 1: Identity Advisory Transaction Lock (Global Strict Lock Hierarchy)
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || p_normalized_email));

    -- Tier 3: Lock referenced challenge row for authoritative validation
    SELECT * INTO v_challenge
    FROM private_auth.auth_challenges
    WHERE challenge_id = p_challenge_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'challenge_not_found'::TEXT;
        RETURN;
    END IF;

    -- CRITICAL R11/R12 FIX: Compute fresh database timestamp AFTER acquiring Tier 1 and Tier 3 locks
    v_now := clock_timestamp();

    -- 1. Validate Normalized Email
    IF v_challenge.normalized_email != p_normalized_email THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'email_mismatch'::TEXT;
        RETURN;
    END IF;

    -- 2. Validate Challenge Status
    IF v_challenge.status != 'pending_provisioning' THEN
        IF v_challenge.status = 'consumed' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'challenge_already_consumed'::TEXT;
        ELSIF v_challenge.status = 'superseded' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'challenge_superseded'::TEXT;
        ELSIF v_challenge.status = 'issued' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'challenge_not_verified'::TEXT;
        ELSE
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'invalid_challenge_status'::TEXT;
        END IF;
        RETURN;
    END IF;

    -- 3. Validate Provisioning Grant ID and Expiry (Post-Lock R11/R12)
    IF p_provisioning_grant_id IS NULL OR v_challenge.provisioning_grant_id IS NULL OR v_challenge.provisioning_grant_id != p_provisioning_grant_id THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'grant_mismatch'::TEXT;
        RETURN;
    END IF;

    -- Expiry Check: Grant is valid ONLY while v_now < grant_expires_at. At v_now >= grant_expires_at, fail closed!
    IF v_challenge.grant_expires_at IS NULL OR v_now >= v_challenge.grant_expires_at THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'grant_expired'::TEXT;
        RETURN;
    END IF;

    -- 4. Derive and Enforce Purpose-to-Operation Mapping
    IF v_challenge.purpose = 'signup_initial_password' THEN
        v_expected_op := 'enroll_initial_password'::private_auth.operation_type;
    ELSIF v_challenge.purpose = 'recovery_password_reset' THEN
        v_expected_op := 'recovery_password_reset'::private_auth.operation_type;
    ELSE
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'unsupported_challenge_purpose'::TEXT;
        RETURN;
    END IF;

    IF p_operation_type IS NOT NULL AND p_operation_type != v_expected_op THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'operation_purpose_mismatch'::TEXT;
        RETURN;
    END IF;

    -- 5. Strict Target Identity Binding & Lifecycle Enforcement (R10, R11 & R12 — M1 Hardened)
    IF p_target_user_id IS NULL AND v_challenge.user_id IS NULL THEN
        RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'target_user_id_required'::TEXT;
        RETURN;
    END IF;

    IF v_challenge.purpose = 'recovery_password_reset' THEN
        IF v_challenge.user_id IS NULL THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'recovery_target_user_missing'::TEXT;
            RETURN;
        END IF;
        IF p_target_user_id IS NOT NULL AND p_target_user_id != v_challenge.user_id THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'user_id_mismatch'::TEXT;
            RETURN;
        END IF;
        v_bound_user_id := v_challenge.user_id;

        -- Tier 4: Recovery Branch Lifecycle Row Lock & Eligibility (M1 — PRRT_kwDOVtCmZc66HSz6)
        SELECT * INTO v_lifecycle
        FROM private_auth.identity_lifecycle
        WHERE user_id = v_bound_user_id
        FOR UPDATE;

        IF NOT FOUND THEN
            -- Check auth.users for existing account credentials
            SELECT email, encrypted_password INTO v_auth_user_email, v_auth_user_pwd
            FROM auth.users
            WHERE id = v_bound_user_id;

            IF NOT FOUND THEN
                RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'target_user_not_found'::TEXT;
                RETURN;
            END IF;

            IF v_auth_user_pwd IS NOT NULL AND v_auth_user_pwd <> '' AND
               EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_bound_user_id
                 AND u.email_confirmed_at IS NOT NULL
                 AND u.raw_app_meta_data ->> 'b2_provisional' IS DISTINCT FROM 'true') THEN
                INSERT INTO private_auth.identity_lifecycle (
                    user_id, normalized_email, lifecycle_stage, enrolled_at
                ) VALUES (
                    v_bound_user_id, p_normalized_email, 'enrolled_password_complete', v_now
                ) ON CONFLICT (user_id) DO UPDATE
                  SET lifecycle_stage = 'enrolled_password_complete', updated_at = v_now
                RETURNING * INTO v_lifecycle;
            ELSE
                RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'missing_identity_lifecycle'::TEXT;
                RETURN;
            END IF;
        END IF;

        IF v_lifecycle.lifecycle_stage = 'quarantined_indeterminate' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'identity_quarantined'::TEXT;
            RETURN;
        ELSIF v_lifecycle.lifecycle_stage != 'enrolled_password_complete' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'account_not_enrolled'::TEXT;
            RETURN;
        END IF;

    ELSIF v_challenge.purpose = 'signup_initial_password' THEN
        IF v_challenge.user_id IS NOT NULL THEN
            IF p_target_user_id IS NOT NULL AND p_target_user_id != v_challenge.user_id THEN
                RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'user_id_mismatch'::TEXT;
                RETURN;
            END IF;
            v_bound_user_id := v_challenge.user_id;
        ELSE
            -- Genuinely new signup must have provisional identity bound via complete_provisional_creation
            SELECT email INTO v_auth_user_email
            FROM auth.users
            WHERE id = p_target_user_id;

            IF NOT FOUND THEN
                RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'target_user_not_found'::TEXT;
                RETURN;
            END IF;

            IF lower(trim(v_auth_user_email)) != p_normalized_email THEN
                RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'target_user_email_mismatch'::TEXT;
                RETURN;
            END IF;

            v_bound_user_id := p_target_user_id;
        END IF;

        -- Tier 4: Identity Lifecycle Row Lock & Eligibility Enforcement (Stage 2 — PRRT_kwDOVtCmZc66F5EZ)
        SELECT * INTO v_lifecycle
        FROM private_auth.identity_lifecycle
        WHERE user_id = v_bound_user_id
        FOR UPDATE;

        IF NOT FOUND THEN
            -- Check auth.users for missing lifecycle record
            SELECT email, encrypted_password INTO v_auth_user_email, v_auth_user_pwd
            FROM auth.users
            WHERE id = v_bound_user_id;

            IF NOT FOUND THEN
                RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'target_user_not_found'::TEXT;
                RETURN;
            END IF;

            -- A hash alone can be GoTrue's inaccessible provisional password.
            -- Never manufacture an enrolled lifecycle for a missing signup binding.
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID,
                NULL::private_auth.operation_type, 'missing_identity_lifecycle'::TEXT;
            RETURN;
        END IF;

        -- Enforce strict lifecycle stage eligibility
        IF v_lifecycle.lifecycle_stage = 'enrolled_password_complete' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'account_already_enrolled'::TEXT;
            RETURN;
        ELSIF v_lifecycle.lifecycle_stage = 'quarantined_indeterminate' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'identity_quarantined'::TEXT;
            RETURN;
        ELSIF v_lifecycle.lifecycle_stage != 'provisional_created' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'invalid_lifecycle_stage'::TEXT;
            RETURN;
        END IF;

        -- The provider-created hash must still equal the bound provisional hash.
        -- A different hash is an untrusted password mutation, not enrollment.
        SELECT email, encrypted_password INTO v_auth_user_email, v_auth_user_pwd
        FROM auth.users
        WHERE id = v_bound_user_id;

        IF NOT FOUND OR lower(trim(v_auth_user_email)) != p_normalized_email OR
           v_auth_user_pwd IS NULL OR v_auth_user_pwd = '' OR
           v_lifecycle.provisional_password_digest IS NULL OR
           encode(sha256(convert_to(v_auth_user_pwd, 'UTF8')), 'hex') !=
             v_lifecycle.provisional_password_digest OR
           NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_bound_user_id
             AND u.email_confirmed_at IS NULL
             AND u.raw_app_meta_data ->> 'b2_provisional' = 'true'
             AND u.raw_app_meta_data ->> 'b2_operation_id' =
               v_lifecycle.last_operation_id::TEXT) THEN
            UPDATE private_auth.identity_lifecycle
            SET lifecycle_stage = 'quarantined_indeterminate',
                quarantined_at = v_now, quarantine_reason = 'provisional_provider_state_changed',
                updated_at = v_now
            WHERE user_id = v_bound_user_id;

            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID,
                NULL::private_auth.operation_type, 'provisional_provider_state_changed'::TEXT;
            RETURN;
        END IF;
    END IF;

    -- 6. Insert Durable Operation Record with Fencing & Unique Index Handling
    BEGIN
        INSERT INTO private_auth.admin_operation_ledger (
            challenge_id, normalized_email, target_user_id, operation_type,
            status, worker_lease_id, lease_expires_at, fencing_token, idempotency_payload_hash
        ) VALUES (
            p_challenge_id, p_normalized_email, v_bound_user_id, v_expected_op,
            'executing', p_worker_lease_id, v_now + INTERVAL '30 seconds', 1, p_idempotency_payload_hash
        )
        RETURNING admin_operation_ledger.operation_id, admin_operation_ledger.fencing_token
        INTO v_op_id, v_token;

        -- Atomically update lifecycle to enrollment_pending
        IF v_challenge.purpose = 'signup_initial_password' THEN
            UPDATE private_auth.identity_lifecycle
            SET lifecycle_stage = 'enrollment_pending',
                updated_at = v_now
            WHERE user_id = v_bound_user_id;

            IF v_challenge.user_id IS NULL THEN
                UPDATE private_auth.auth_challenges
                SET user_id = v_bound_user_id
                WHERE id = v_challenge.id;
            END IF;
        END IF;

        RETURN QUERY SELECT TRUE, v_op_id, v_token, v_bound_user_id, v_expected_op, NULL::TEXT;
        RETURN;
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_err_constraint = CONSTRAINT_NAME;
        IF v_err_constraint = 'uq_admin_ledger_challenge_operation' THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'challenge_already_claimed'::TEXT;
        ELSIF v_err_constraint IN ('uq_admin_ledger_single_enrollment_user', 'uq_admin_ledger_single_enrollment_email') THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'enrollment_conflict_identity_locked'::TEXT;
        ELSIF v_err_constraint IN ('uq_admin_ledger_active_recovery_user', 'uq_admin_ledger_active_recovery_email') THEN
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'recovery_conflict_identity_locked'::TEXT;
        ELSE
            RETURN QUERY SELECT FALSE, NULL::UUID, NULL::BIGINT, NULL::UUID, NULL::private_auth.operation_type, 'identity_conflict_generic'::TEXT;
        END IF;
        RETURN;
    END;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Offline B2 prototype: terminal transition after a trusted Admin API response.
-- The caller must pass its original worker lease and fencing token. A timed-out
-- or ambiguous Admin response MUST request quarantine, never a blind retry.
CREATE OR REPLACE FUNCTION private_auth.finalize_password_operation(
    p_operation_id UUID,
    p_worker_lease_id UUID,
    p_fencing_token BIGINT,
    p_outcome TEXT
) RETURNS TABLE (completed BOOLEAN, conflict_code TEXT) AS $$
DECLARE
    v_meta RECORD;
    v_op RECORD;
    v_challenge RECORD;
    v_lifecycle RECORD;
    v_auth_email TEXT;
    v_auth_password TEXT;
    v_auth_confirmed TIMESTAMPTZ;
    v_auth_metadata JSONB;
    v_now TIMESTAMPTZ;
BEGIN
    IF p_outcome IS NULL OR p_outcome NOT IN ('completed', 'quarantined_indeterminate') THEN
        RETURN QUERY SELECT FALSE, 'invalid_outcome'::TEXT;
        RETURN;
    END IF;

    SELECT normalized_email, challenge_id INTO v_meta
    FROM private_auth.admin_operation_ledger WHERE operation_id = p_operation_id;
    IF NOT FOUND THEN
        RETURN QUERY SELECT FALSE, 'operation_not_found'::TEXT;
        RETURN;
    END IF;

    -- Preserve the accepted lock order: identity, challenge, lifecycle, ledger.
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || v_meta.normalized_email));
    SELECT * INTO v_challenge FROM private_auth.auth_challenges
    WHERE challenge_id = v_meta.challenge_id FOR UPDATE;
    SELECT * INTO v_lifecycle FROM private_auth.identity_lifecycle
    WHERE normalized_email = v_meta.normalized_email FOR UPDATE;
    SELECT * INTO v_op FROM private_auth.admin_operation_ledger
    WHERE operation_id = p_operation_id FOR UPDATE;
    v_now := clock_timestamp();

    IF v_op.status != 'executing' OR
       v_op.operation_type NOT IN ('enroll_initial_password', 'recovery_password_reset') OR
       v_op.worker_lease_id != p_worker_lease_id OR
       v_op.fencing_token != p_fencing_token THEN
        RETURN QUERY SELECT FALSE, 'invalid_operation_lease'::TEXT;
        RETURN;
    END IF;

    IF p_outcome = 'quarantined_indeterminate' OR
       v_now >= v_op.lease_expires_at OR
       v_challenge.challenge_id IS NULL OR
       v_challenge.status != 'pending_provisioning' OR
       v_challenge.normalized_email != v_op.normalized_email OR
       v_lifecycle.user_id IS NULL OR
       v_lifecycle.user_id != v_op.target_user_id THEN
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate', completed_at = v_now,
            error_log = 'admin_outcome_or_binding_indeterminate'
        WHERE operation_id = p_operation_id;
        UPDATE private_auth.identity_lifecycle
        SET lifecycle_stage = 'quarantined_indeterminate', quarantined_at = v_now,
            quarantine_reason = 'admin_outcome_or_binding_indeterminate', updated_at = v_now
        WHERE normalized_email = v_op.normalized_email
          AND user_id = v_op.target_user_id;
        UPDATE private_auth.auth_challenges
        SET status = 'consumed', consumed_at = v_now
        WHERE challenge_id = v_op.challenge_id AND status = 'pending_provisioning';
        RETURN QUERY SELECT FALSE, 'operation_quarantined'::TEXT;
        RETURN;
    END IF;

    SELECT lower(trim(email)), encrypted_password, email_confirmed_at, raw_app_meta_data
    INTO v_auth_email, v_auth_password, v_auth_confirmed, v_auth_metadata
    FROM auth.users WHERE id = v_op.target_user_id;
    IF NOT FOUND OR v_auth_email != v_op.normalized_email OR
       v_auth_password IS NULL OR v_auth_password = '' OR
       (v_op.operation_type = 'enroll_initial_password' AND
         (v_lifecycle.lifecycle_stage != 'enrollment_pending' OR
          v_lifecycle.provisional_password_digest IS NULL OR
          encode(sha256(convert_to(v_auth_password, 'UTF8')), 'hex') =
            v_lifecycle.provisional_password_digest OR
          v_auth_confirmed IS NULL OR
          v_auth_metadata ->> 'b2_provisional' IS DISTINCT FROM 'false' OR
          v_auth_metadata ->> 'b2_operation_id' IS DISTINCT FROM p_operation_id::TEXT)) OR
       (v_op.operation_type = 'recovery_password_reset' AND
        (v_lifecycle.lifecycle_stage != 'enrolled_password_complete' OR
         v_auth_confirmed IS NULL OR
         v_auth_metadata ->> 'b2_provisional' IS DISTINCT FROM 'false' OR
         v_auth_metadata ->> 'b2_operation_id' IS DISTINCT FROM p_operation_id::TEXT)) THEN
        UPDATE private_auth.admin_operation_ledger
        SET status = 'quarantined_indeterminate', completed_at = v_now,
            error_log = 'admin_identity_or_lifecycle_indeterminate'
        WHERE operation_id = p_operation_id;
        UPDATE private_auth.identity_lifecycle
        SET lifecycle_stage = 'quarantined_indeterminate', quarantined_at = v_now,
            quarantine_reason = 'admin_identity_or_lifecycle_indeterminate', updated_at = v_now
        WHERE normalized_email = v_op.normalized_email
          AND user_id = v_op.target_user_id;
        UPDATE private_auth.auth_challenges
        SET status = 'consumed', consumed_at = v_now
        WHERE challenge_id = v_op.challenge_id AND status = 'pending_provisioning';
        RETURN QUERY SELECT FALSE, 'operation_quarantined'::TEXT;
        RETURN;
    END IF;

    UPDATE private_auth.admin_operation_ledger
    SET status = 'completed', completed_at = v_now
    WHERE operation_id = p_operation_id;
    UPDATE private_auth.identity_lifecycle
    SET lifecycle_stage = 'enrolled_password_complete', enrolled_at = COALESCE(enrolled_at, v_now),
        provisional_password_digest = NULL,
        last_operation_id = p_operation_id, updated_at = v_now
    WHERE user_id = v_op.target_user_id;
    UPDATE private_auth.auth_challenges
    SET status = 'consumed', consumed_at = v_now
    WHERE challenge_id = v_op.challenge_id AND status = 'pending_provisioning';
    RETURN QUERY SELECT TRUE, NULL::TEXT;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- An uncertain external Admin call is terminal until independent reconciliation.
CREATE OR REPLACE FUNCTION private_auth.quarantine_admin_operation(
    p_operation_id UUID,
    p_worker_lease_id UUID,
    p_fencing_token BIGINT
) RETURNS BOOLEAN AS $$
DECLARE
    v_meta RECORD;
    v_challenge RECORD;
    v_lifecycle RECORD;
    v_op RECORD;
    v_now TIMESTAMPTZ;
BEGIN
    SELECT normalized_email, challenge_id INTO v_meta
    FROM private_auth.admin_operation_ledger WHERE operation_id = p_operation_id;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || v_meta.normalized_email));
    SELECT * INTO v_challenge FROM private_auth.auth_challenges
    WHERE challenge_id = v_meta.challenge_id FOR UPDATE;
    SELECT * INTO v_lifecycle FROM private_auth.identity_lifecycle
    WHERE normalized_email = v_meta.normalized_email FOR UPDATE;
    SELECT * INTO v_op FROM private_auth.admin_operation_ledger
    WHERE operation_id = p_operation_id FOR UPDATE;
    IF v_op.status != 'executing' OR v_op.worker_lease_id != p_worker_lease_id OR
       v_op.fencing_token != p_fencing_token THEN RETURN FALSE; END IF;
    v_now := clock_timestamp();
    UPDATE private_auth.admin_operation_ledger
    SET status = 'quarantined_indeterminate', completed_at = v_now,
        error_log = 'external_admin_outcome_indeterminate'
    WHERE operation_id = p_operation_id;
    UPDATE private_auth.identity_lifecycle
    SET lifecycle_stage = 'quarantined_indeterminate', quarantined_at = v_now,
        quarantine_reason = 'external_admin_outcome_indeterminate', updated_at = v_now
    WHERE normalized_email = v_meta.normalized_email
      AND user_id = v_op.target_user_id;
    UPDATE private_auth.auth_challenges
    SET status = 'consumed', consumed_at = v_now
    WHERE challenge_id = v_meta.challenge_id AND status = 'pending_provisioning';
    RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- A worker may die after the external Admin call. An expired lease is never
-- reissued or silently completed; a separate trusted worker quarantines it.
CREATE OR REPLACE FUNCTION private_auth.quarantine_expired_admin_operation(
    p_operation_id UUID
) RETURNS BOOLEAN AS $$
DECLARE
    v_meta RECORD;
    v_challenge RECORD;
    v_lifecycle RECORD;
    v_op RECORD;
    v_now TIMESTAMPTZ;
BEGIN
    SELECT normalized_email, challenge_id INTO v_meta
    FROM private_auth.admin_operation_ledger WHERE operation_id = p_operation_id;
    IF NOT FOUND THEN RETURN FALSE; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('auth_identity:' || v_meta.normalized_email));
    SELECT * INTO v_challenge FROM private_auth.auth_challenges
    WHERE challenge_id = v_meta.challenge_id FOR UPDATE;
    SELECT * INTO v_lifecycle FROM private_auth.identity_lifecycle
    WHERE normalized_email = v_meta.normalized_email FOR UPDATE;
    SELECT * INTO v_op FROM private_auth.admin_operation_ledger
    WHERE operation_id = p_operation_id FOR UPDATE;
    v_now := clock_timestamp();
    IF v_op.status NOT IN ('claimed', 'executing', 'reconciling') OR
       v_now < v_op.lease_expires_at THEN RETURN FALSE; END IF;
    UPDATE private_auth.admin_operation_ledger
    SET status = 'quarantined_indeterminate', completed_at = v_now,
        error_log = 'worker_interrupted_after_lease_expiry'
    WHERE operation_id = p_operation_id;
    UPDATE private_auth.identity_lifecycle
    SET lifecycle_stage = 'quarantined_indeterminate', quarantined_at = v_now,
        quarantine_reason = 'worker_interrupted_after_lease_expiry', updated_at = v_now
    WHERE normalized_email = v_meta.normalized_email
      AND user_id = v_op.target_user_id;
    UPDATE private_auth.auth_challenges
    SET status = 'consumed', consumed_at = v_now
    WHERE challenge_id = v_meta.challenge_id AND status = 'pending_provisioning';
    RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Authoritative Transactional Challenge Retention Cleanup (Stage 4 — R9 & R11)
CREATE OR REPLACE FUNCTION private_auth.cleanup_expired_challenges(
    p_retention_interval INTERVAL DEFAULT INTERVAL '24 hours'
) RETURNS TABLE (
    purged_challenges INT,
    purged_logs INT
) AS $$
DECLARE
    v_purged_challenges INT := 0;
    v_purged_logs INT := 0;
    v_cutoff TIMESTAMPTZ := clock_timestamp() - p_retention_interval;
BEGIN
    -- Purge ephemeral auth_challenges that are:
    -- (1) consumed with terminal operations, OR
    -- (2) expired and unverified, OR
    -- (3) superseded, OR
    -- (4) failed_terminal, OR
    -- (5) abandoned post-verify with expired grants (PRRT_kwDOVtCmZc659g81).
    -- STRICT INVARIANT: NEVER delete challenges associated with active, reconciling, or quarantined operations!
    -- STRICT INVARIANT: identity_lifecycle and admin_operation_ledger are completely decoupled and retained intact!
    -- CRITICAL M3 FIX: Scoped NOT EXISTS across all operations for this challenge safely handles 1-to-many operations (PRRT_kwDOVtCmZc66HS0C)
    WITH deletable AS (
        SELECT c.id
        FROM private_auth.auth_challenges c
        WHERE c.created_at < v_cutoff
          AND (
              -- Case 1: Consumed
              c.status = 'consumed'
              OR
              -- Case 2: Expired without verification
              (c.status = 'issued' AND c.expires_at < v_cutoff)
              OR
              -- Case 3: Superseded challenge
              c.status = 'superseded'
              OR
              -- Case 4: Terminal failure challenge
              c.status = 'failed_terminal'
              OR
              -- Case 5: Verified challenge abandoned before or after claim with expired grant
              (c.status IN ('pending_provisioning', 'provisioning_failed_retryable')
               AND c.grant_expires_at < v_cutoff)
          )
          -- CRITICAL M3 FIX: Scoped NOT EXISTS across all associated operations
          AND NOT EXISTS (
              SELECT 1
              FROM private_auth.admin_operation_ledger o
              WHERE o.challenge_id = c.challenge_id
                AND o.status IN ('claimed', 'executing', 'reconciling', 'quarantined_indeterminate')
          )
        FOR UPDATE OF c SKIP LOCKED
    ),
    deleted_chal AS (
        DELETE FROM private_auth.auth_challenges
        WHERE id IN (SELECT id FROM deletable)
        RETURNING id
    ),
    deleted_logs AS (
        DELETE FROM private_auth.email_send_log
        WHERE created_at < (clock_timestamp() - INTERVAL '7 days')
        RETURNING id
    )
    SELECT
        (SELECT COUNT(*)::INT FROM deleted_chal),
        (SELECT COUNT(*)::INT FROM deleted_logs)
    INTO v_purged_challenges, v_purged_logs;

    RETURN QUERY SELECT v_purged_challenges, v_purged_logs;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Custom Access Token Hook with Fail-Closed Allowlist & RFC 8176 Object-Array AMR (P1-1, R4, R9 & R12 Hardened — H1, M4)
CREATE OR REPLACE FUNCTION private_auth.custom_access_token_hook(event JSONB)
RETURNS JSONB AS $$
DECLARE
    claims JSONB;
    amr_array JSONB;
    amr_elem JSONB;
    v_auth_method TEXT;
    v_has_password BOOLEAN := FALSE;
    v_has_disallowed BOOLEAN := FALSE;
    amr_method TEXT;
BEGIN
    -- Top-level authentication method from Supabase hook contract (R13 — PRRT_kwDOVtCmZc66It35)
    v_auth_method := event->>'authentication_method';

    -- Strict fail-closed check on top-level authentication_method
    IF v_auth_method IS NULL OR v_auth_method NOT IN ('password', 'token_refresh') THEN
        RAISE EXCEPTION 'Access Denied: authentication_method % not permitted by policy', COALESCE(v_auth_method, 'NULL')
            USING ERRCODE = '42501',
                  HINT = 'Only password and valid token_refresh authentication methods are permitted';
    END IF;

    -- Extract claims object from event
    claims := event->'claims';
    IF claims IS NULL OR jsonb_typeof(claims) != 'object' THEN
        RAISE EXCEPTION 'Access Denied: claims object missing or malformed'
            USING ERRCODE = '42501';
    END IF;

    amr_array := claims->'amr';

    IF amr_array IS NULL OR jsonb_typeof(amr_array) != 'array' OR jsonb_array_length(amr_array) = 0 THEN
        RAISE EXCEPTION 'Access Denied: AMR array missing or empty'
            USING ERRCODE = '42501';
    END IF;

    -- Complete AMR Array Traversal & Mixed AMR Rejection (H1 & R13)
    FOR amr_elem IN SELECT * FROM jsonb_array_elements(amr_array) LOOP
        IF jsonb_typeof(amr_elem) = 'object' THEN
            amr_method := amr_elem->>'method';
        ELSIF jsonb_typeof(amr_elem) = 'string' THEN
            amr_method := amr_elem#>>'{}';
        ELSE
            amr_method := NULL;
        END IF;

        IF amr_method = 'password' THEN
            v_has_password := TRUE;
        ELSIF amr_method IN ('otp', 'recovery', 'magiclink', 'signup', 'invite', 'anonymous', 'oauth', 'sso') OR amr_method IS NULL THEN
            v_has_disallowed := TRUE;
        ELSE
            -- Unknown/unrecognized method rejected fail-closed
            v_has_disallowed := TRUE;
        END IF;
    END LOOP;

    -- Mixed AMR or missing password method is strictly denied
    IF NOT v_has_password OR v_has_disallowed THEN
        RAISE EXCEPTION 'Access Denied: AMR method not authorized by policy (allowlist: pure password only, no mixed or non-password methods)'
            USING ERRCODE = '42501',
                  HINT = 'Direct OTP token exchange and mixed AMR sessions are rejected by fail-closed hook policy';
    END IF;

    claims := jsonb_set(claims, '{user_metadata, amr_authenticated}', '"true"'::jsonb);
    claims := jsonb_set(claims, '{app_metadata, security_role}', '"authenticated_user"'::jsonb);
    event := jsonb_set(event, '{claims}', claims);
    RETURN event;
END;$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';

-- Least-Privilege Role & Execution Grants (M4 — PRRT_kwDOVtCmZc66HS0F)
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private_auth FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA private_auth FROM PUBLIC;

-- Grant execution to trusted service_role only (Edge Functions)
GRANT EXECUTE ON FUNCTION private_auth.reserve_email_send(TEXT, private_auth.challenge_purpose) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.issue_otp_challenge(TEXT, private_auth.challenge_purpose, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.read_identity_lifecycle(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.resolve_provisioning_grant(TEXT, private_auth.challenge_purpose, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.mark_email_dispatch(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.verify_otp_challenge(UUID, TEXT, private_auth.challenge_purpose, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.reserve_provisional_creation(UUID, UUID, TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.complete_provisional_creation(UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.claim_admin_operation(UUID, UUID, TEXT, UUID, private_auth.operation_type, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.finalize_password_operation(UUID, UUID, BIGINT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.quarantine_admin_operation(UUID, UUID, BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.quarantine_expired_admin_operation(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION private_auth.cleanup_expired_challenges(INTERVAL) TO service_role;

-- Grant execution to supabase_auth_admin for token hook
GRANT EXECUTE ON FUNCTION private_auth.custom_access_token_hook(JSONB) TO supabase_auth_admin;
GRANT USAGE ON SCHEMA private_auth TO service_role, supabase_auth_admin;

-- Local prototype access boundary: direct client roles receive no schema or table privileges.
REVOKE ALL ON SCHEMA private_auth FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA private_auth FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA private_auth FROM anon, authenticated;
ALTER TABLE private_auth.auth_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.challenge_cooldown_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.identity_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.admin_operation_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.email_send_log ENABLE ROW LEVEL SECURITY;
