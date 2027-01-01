-- Disposable B2 only, after the resource fixture and Storage service initialization.
-- The operator creates the private, non-versioned bucket via the local Storage API.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('storage.buckets'::regclass,'storage.objects'::regclass)
      AND relrowsecurity) <> 2 OR NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='b2-synthetic'
      AND NOT public AND versioning_status='DISABLED' AND file_size_limit=4096) THEN
    RAISE EXCEPTION 'private Storage prerequisites missing';
  END IF;
END
$$;
CREATE ROLE b2_storage_broker NOLOGIN NOINHERIT;
CREATE ROLE b2_storage_io NOLOGIN NOINHERIT;
GRANT b2_storage_broker TO authenticator;
-- The pinned Storage connection already has membership in authenticator.
-- Do not alter the reserved admin role. Keep IO outside the REST schemas.
GRANT b2_storage_io TO authenticator;
CREATE SCHEMA b2_storage_policy;
REVOKE ALL ON SCHEMA b2_storage_policy FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA b2_storage_policy TO b2_storage_io;
GRANT USAGE ON SCHEMA private_auth TO b2_storage_broker;
GRANT USAGE ON SCHEMA storage TO b2_storage_io;
GRANT SELECT, INSERT, DELETE ON storage.objects TO b2_storage_io;

CREATE TABLE private_auth.local_storage_operations (
  user_id uuid NOT NULL, operation_id uuid NOT NULL, object_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('upload','cleanup')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 4096),
  sample text NOT NULL CHECK (sample IN ('A','B')),
  done boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id,operation_id), UNIQUE (object_id,action)
);
CREATE TABLE private_auth.local_storage_slots (
  user_id uuid PRIMARY KEY, object_id uuid NOT NULL UNIQUE,
  phase text NOT NULL CHECK (phase IN ('upload','ready','cleanup'))
);
ALTER TABLE private_auth.local_storage_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_auth.local_storage_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private_auth.local_storage_operations, private_auth.local_storage_slots
  FROM PUBLIC, anon, authenticated, service_role, b2_resource_broker, b2_storage_broker, b2_storage_io;

-- Only pending inserts, reads of mapped objects and pending deletes. The IO
-- credential cannot invoke broker RPCs or choose a new mapping.
CREATE FUNCTION b2_storage_policy.local_storage_mapped(p_name text, p_phase text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM private_auth.local_storage_slots
    WHERE object_id::text = p_name AND (p_phase IS NULL OR phase = p_phase))
$$;
REVOKE ALL ON FUNCTION b2_storage_policy.local_storage_mapped(text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION b2_storage_policy.local_storage_mapped(text,text) TO b2_storage_io;
CREATE POLICY b2_storage_read ON storage.objects FOR SELECT TO b2_storage_io
  USING (bucket_id = 'b2-synthetic' AND b2_storage_policy.local_storage_mapped(name,NULL));
CREATE POLICY b2_storage_insert ON storage.objects FOR INSERT TO b2_storage_io
  WITH CHECK (bucket_id = 'b2-synthetic' AND b2_storage_policy.local_storage_mapped(name,'upload'));
CREATE POLICY b2_storage_delete ON storage.objects FOR DELETE TO b2_storage_io
  USING (bucket_id = 'b2-synthetic' AND b2_storage_policy.local_storage_mapped(name,'cleanup'));
CREATE POLICY b2_storage_client_deny ON storage.objects AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (bucket_id <> 'b2-synthetic') WITH CHECK (bucket_id <> 'b2-synthetic');
CREATE POLICY b2_bucket_client_deny ON storage.buckets AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (id <> 'b2-synthetic') WITH CHECK (id <> 'b2-synthetic');

-- A committed reservation is the only permission to send one external write.
-- Readback independently observes Storage's catalog. It never retries IO or
-- infers physical erasure from a missing catalog row.
CREATE FUNCTION private_auth.local_storage_step(
  p_user_id uuid, p_session_id uuid, p_action text, p_operation_id uuid, p_size integer, p_sample text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  slot private_auth.local_storage_slots%ROWTYPE;
  op private_auth.local_storage_operations%ROWTYPE;
  dispatch boolean := false;
BEGIN
  PERFORM private_auth.assert_local_resource_access(p_user_id,p_session_id);
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='b2-synthetic' AND public=false
      AND versioning_status='DISABLED' AND file_size_limit=4096) THEN RAISE EXCEPTION 'request rejected'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('b2-storage:' || p_user_id::text,0));
  SELECT * INTO slot FROM private_auth.local_storage_slots WHERE user_id=p_user_id FOR UPDATE;
  IF p_action='download' AND p_operation_id IS NULL AND p_size IS NULL AND p_sample IS NULL THEN
    IF slot.phase IS DISTINCT FROM 'ready' THEN RAISE EXCEPTION 'request rejected'; END IF;
    SELECT * INTO STRICT op FROM private_auth.local_storage_operations
      WHERE user_id=p_user_id AND object_id=slot.object_id AND action='upload' AND done;
    RETURN jsonb_build_object('object',slot.object_id,'size',op.size_bytes,'sample',op.sample);
  END IF;
  IF p_operation_id IS NULL OR p_action IS NULL OR p_action NOT IN ('upload','cleanup','operation')
      OR (p_action='upload' AND (p_size IS NULL OR p_size NOT BETWEEN 1 AND 4096
          OR p_sample IS NULL OR p_sample NOT IN ('A','B')))
      OR (p_action<>'upload' AND (p_size IS NOT NULL OR p_sample IS NOT NULL))
    THEN RAISE EXCEPTION 'request rejected'; END IF;
  SELECT * INTO op FROM private_auth.local_storage_operations
    WHERE user_id=p_user_id AND operation_id=p_operation_id FOR UPDATE;
  IF p_action='operation' THEN
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NOT op.done AND slot.object_id=op.object_id AND slot.phase=op.action THEN
      IF op.action='upload' AND EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id='b2-synthetic'
          AND name=op.object_id::text AND metadata->>'size'=op.size_bytes::text
          AND metadata->>'mimetype'='application/octet-stream') THEN
        UPDATE private_auth.local_storage_slots SET phase='ready' WHERE user_id=p_user_id;
        op.done := true;
      ELSIF op.action='cleanup' AND NOT EXISTS (SELECT 1 FROM storage.objects
          WHERE bucket_id='b2-synthetic' AND name=op.object_id::text) THEN
        DELETE FROM private_auth.local_storage_slots WHERE user_id=p_user_id;
        op.done := true;
      END IF;
      IF op.done THEN
        UPDATE private_auth.local_storage_operations SET done=true
          WHERE user_id=p_user_id AND operation_id=p_operation_id;
      END IF;
    END IF;
  ELSIF FOUND THEN
    IF op.action<>p_action OR (p_action='upload' AND (op.size_bytes<>p_size OR op.sample<>p_sample))
      THEN RAISE EXCEPTION 'request rejected'; END IF;
  ELSE
    IF p_action='upload' AND slot.user_id IS NULL THEN
      INSERT INTO private_auth.local_storage_slots VALUES (p_user_id,gen_random_uuid(),'upload') RETURNING * INTO slot;
      INSERT INTO private_auth.local_storage_operations VALUES
        (p_user_id,p_operation_id,slot.object_id,'upload',p_size,p_sample,false) RETURNING * INTO op;
    ELSIF p_action='cleanup' AND slot.phase='ready' THEN
      UPDATE private_auth.local_storage_slots SET phase='cleanup' WHERE user_id=p_user_id;
      INSERT INTO private_auth.local_storage_operations
        SELECT p_user_id,p_operation_id,slot.object_id,'cleanup',size_bytes,sample,false
        FROM private_auth.local_storage_operations
        WHERE user_id=p_user_id AND object_id=slot.object_id AND action='upload' AND done
        RETURNING * INTO STRICT op;
    ELSE RAISE EXCEPTION 'request rejected';
    END IF;
    dispatch := true;
  END IF;
  RETURN jsonb_build_object('operationId',op.operation_id,'action',op.action,'done',op.done,
    'dispatch',dispatch,'object',CASE WHEN dispatch THEN op.object_id END);
END
$$;
REVOKE ALL ON FUNCTION private_auth.local_storage_step(uuid,uuid,text,uuid,integer,text)
  FROM PUBLIC, anon, authenticated, service_role, b2_storage_io, b2_resource_broker;
GRANT EXECUTE ON FUNCTION private_auth.local_storage_step(uuid,uuid,text,uuid,integer,text) TO b2_storage_broker;
COMMIT;
