-- Disposable B2 only. No Auth table or broker ledger changes.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE b2_delivery_broker NOLOGIN NOINHERIT;
GRANT b2_delivery_broker TO authenticator;
GRANT USAGE ON SCHEMA private_auth TO b2_delivery_broker;

-- Pin the recipient tagging key for the lifetime of this disposable database.
-- Changing it on worker restart must not create a new set of recipient budgets.
CREATE TABLE private_auth.local_delivery_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  key_tag text NOT NULL CHECK (key_tag ~ '^[0-9a-f]{64}$')
);
CREATE TABLE private_auth.local_native_deliveries (
  event_id uuid PRIMARY KEY,
  recipient text NOT NULL CHECK (recipient ~ '^[0-9a-f]{64}$'),
  binding text NOT NULL CHECK (binding ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK (state IN ('pending', 'sent', 'denied')),
  charged_at timestamptz,
  CHECK ((state = 'denied') = (charged_at IS NULL))
);
CREATE INDEX local_delivery_window ON private_auth.local_native_deliveries
  (recipient, charged_at) WHERE charged_at IS NOT NULL;
CREATE UNIQUE INDEX local_delivery_inflight ON private_auth.local_native_deliveries
  (recipient) WHERE state = 'pending';
ALTER TABLE private_auth.local_delivery_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.local_native_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_delivery_config, private_auth.local_native_deliveries
  FROM PUBLIC, anon, authenticated, service_role, b2_delivery_broker;

-- Only the transaction that inserts an allowed event may dispatch mail.
-- A lost reservation response or an unknown Mailpit result leaves a charge
-- pending. Neither a retry nor a different purpose may take over that send.
CREATE FUNCTION private_auth.local_native_delivery(
  p_action text, p_event uuid, p_recipient text, p_binding text, p_key_tag text
) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  prior private_auth.local_native_deliveries%ROWTYPE;
  decision_time timestamptz;
  last_charge timestamptz;
  charges integer;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('reserve','finish','read') OR p_event IS NULL
    OR p_recipient IS NULL OR p_recipient !~ '^[0-9a-f]{64}$'
    OR p_binding IS NULL OR p_binding !~ '^[0-9a-f]{64}$'
    OR p_key_tag IS NULL OR p_key_tag !~ '^[0-9a-f]{64}$' THEN RETURN 'conflict'; END IF;
  IF p_action = 'reserve' THEN
    INSERT INTO private_auth.local_delivery_config(key_tag) VALUES(p_key_tag) ON CONFLICT DO NOTHING;
  END IF;
  IF NOT EXISTS (SELECT FROM private_auth.local_delivery_config WHERE key_tag = p_key_tag) THEN
    RETURN 'conflict';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('b2-delivery:' || p_recipient, 0));
  SELECT * INTO prior FROM private_auth.local_native_deliveries WHERE event_id = p_event FOR UPDATE;
  IF FOUND THEN
    IF prior.recipient <> p_recipient OR prior.binding <> p_binding THEN RETURN 'conflict'; END IF;
    IF p_action = 'finish' AND prior.state = 'pending' THEN
      UPDATE private_auth.local_native_deliveries
      SET state = 'sent', charged_at = GREATEST(charged_at, clock_timestamp()) WHERE event_id = p_event;
      RETURN 'sent';
    END IF;
    RETURN prior.state;
  END IF;
  IF p_action <> 'reserve' THEN RETURN 'conflict'; END IF;

  decision_time := clock_timestamp();
  SELECT count(*), max(charged_at) INTO charges, last_charge
    FROM private_auth.local_native_deliveries
    WHERE recipient = p_recipient AND charged_at > decision_time - interval '1 hour';
  IF charges >= 5 OR last_charge > decision_time - interval '60 seconds'
     OR EXISTS (SELECT FROM private_auth.local_native_deliveries
                WHERE recipient = p_recipient AND state = 'pending') THEN
    -- Remember rejection without charging. A late retry cannot become a send.
    INSERT INTO private_auth.local_native_deliveries(event_id,recipient,binding,state)
      VALUES(p_event,p_recipient,p_binding,'denied');
    RETURN 'denied';
  END IF;
  INSERT INTO private_auth.local_native_deliveries(event_id,recipient,binding,state,charged_at)
    VALUES(p_event,p_recipient,p_binding,'pending',decision_time);
  RETURN 'dispatch';
END
$$;
REVOKE ALL ON FUNCTION private_auth.local_native_delivery(text,uuid,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private_auth.local_native_delivery(text,uuid,text,text,text)
  TO b2_delivery_broker;
COMMIT;
