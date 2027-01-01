# Local Auth review guide

This directory contains the overlay for the pinned Supabase self-hosted release identified in compose.b2.yaml. The overlay supports an owner-approved, isolated B2 development stack with synthetic identities and fake mail. The original machine-specific procedure, inventory and runtime receipts remain in the local preservation record.

## Run checks without a provider

From the repository root with the Node version required by package.json:

~~~sh
npm ci --ignore-scripts
npm run verify
node --test experiments/task06i/b2-offline/offline-auth.test.mjs experiments/task06i/b2-offline/supabase-provider.test.mjs
~~~

These checks cover the local source, state transitions and stubbed provider contracts. Real PostgreSQL and provider integration have separate preconditions and evidence.

## Approved local integration boundary

- On Windows resolve the supported CLI dynamically: `$docker = (Get-Command docker.exe -CommandType Application).Source`. Verify `& $docker --context desktop-linux version` and `& $docker --context desktop-linux compose version` before using the preserved stack. Do not use the internal docker-desktop WSL CLI.
- Use a dedicated disposable project and the official base matching the overlay. Supply pinned images, unique resource names and synthetic credentials through the local environment. Keep effective configuration and secret values out of repo files and logs.
- Check the effective Compose configuration and actual bindings. Publish only the gateway and Mailpit UI on IPv4 loopback. Keep PostgreSQL unpublished and internal services on the isolated project network.
- Initialize the database and required private schema before dependent REST services. Apply schema.prototype.sql only to the verified disposable B2 database with its appropriate provider initialization. Reuse an existing initialized test database only after verifying its identity and schema.
- Keep the local Edge handler and its server credentials inside the isolated stack. Test mail is fake. Inspect the integration test files for their opt-in settings and identity checks.
- The development app accepts only the loopback API and a local public anon key in explicit local development mode. Run device tests with the approved local bridge. Regular release builds retain the preview.

Use the [B2 review record](../../../../.ai/tasks/auth/local-20261204-task06i-b2-offline-auth.md) for the scope and tested results. Hosted integration, database deployment, real email and release activation require their own approvals.

## Native OTP delivery

Use the [delivery record](../../../../.ai/tasks/auth/b2-native-otp-delivery.md) for scope and evidence boundaries. The deterministic file is `native-delivery.test.mjs`. Use this separate opt-in proof on an empty, exclusively owned disposable stack.

1. Keep the six pins, base, Kong routes, loopback bindings, private database and native broker settings. Keep Storage off. Append [compose.delivery.yaml](compose.delivery.yaml) last. Verify the [pinned local hook URI rules](https://github.com/supabase/auth/blob/v2.199.0/internal/conf/configuration.go). The signed callback uses Docker Desktop's host endpoint and the existing loopback gateway. No new listener, SMTP relay, forwarding or extra service. The Auth SMTP setting points at an unused local endpoint so fallback cannot reach Mailpit.
2. Generate two independent random 32-byte values per disposable database. Supply standard base64 as `B2_LOCAL_DELIVERY_LEDGER_KEY` to Functions and prefix the other base64 value with `v1,whsec_` for `B2_LOCAL_SEND_EMAIL_SECRET` on Auth and Functions. Give Functions a separate short-lived synthetic stack JWT `B2_DELIVERY_BROKER_KEY` with role `b2_delivery_broker`. Never print or commit values, raw config, addresses, codes, provider bodies or signatures. Keep the same keys through the restart.
3. After the prototype, broker, profile and resource fixtures, apply [native-delivery.local-fixture.sql](../native-delivery.local-fixture.sql) before REST startup. Confirm the DB identity, 14 private tables with RLS, effective image pins, ownership, network, bindings, disabled fallback, enabled signed hook, six digits, 600 seconds and 60-second frequency before sending. Use only `@example.invalid` synthetic recipients.
4. Generate a fresh lowercase UUID `B2_DELIVERY_PROOF_ID`. Request one broker signup for `restart-<UUID>@example.invalid`. Check one waiting broker preflight, one sent delivery and one Mailpit message. In the disposable private ledger only, seed four older sent rows for that same recipient tag with new event IDs and synthetic bindings at 2, 4, 6 and 8 minutes ago. Restart only the verified Functions container. Confirm changed start time, identical DB identity and five charged slots. Never modify Auth tables, time, limits or the gateway.
5. Give the test process only the existing loopback API, public anon, validated local psql and database identity settings, native broker mode, proof UUID and `B2_LOCAL_DELIVERY_PROOF=1`. Run `node --test --test-reporter=tap experiments/task06i/b2-offline/native-delivery.integration.test.mjs`. Expect five tests, zero skips and seven actual Mailpit messages. This includes a real 61-second wait, private ledger boundary fixtures and one allowed and one suppressed native confirmation resend. Only synthetic positive signup confirmations are submitted for recovery setup. No direct OTP or recovery initiation through blocked routes.
6. Retain only sanitized counters, status and ownership checks privately. Record the exact head, simulated versus observed outcomes and independent review. Validate exclusive ownership again, dispose of this project's six containers, three volumes and private network and verify zero remaining resources. No global cleanup. To return to the prior fixture, omit this overlay, credentials and SQL on a fresh isolated run.

## Native OTP controls

Use the [task record](../../../../.ai/tasks/auth/b2-native-otp-abuse-enforcement.md) for the six independent decisions. The deterministic file is `native-otp.test.mjs`. Keep the opt-in test separate.

1. Verify the clean task head, approved daemon and original six pins. Use a fresh, empty Mailpit and the broker settings below. Keep Storage off. Check private networking, unpublished PostgreSQL, actual loopback bindings, database identity and exclusive project ownership before any synthetic request.
2. Apply the prototype and broker fixtures in the order below. The preserved six-service procedure can retain the accepted profile and resource fixtures. Check the running Auth settings for six digits, 600 seconds, 60-second frequency, email confirmation and Mailpit. Do not change the clock, provider tables, gateway routes or quotas.
3. For the separate restart observation, establish a fifth confirmed failure using only an application fixture with an old send. Verify suppression, restart just the verified project Functions container by its full ID, confirm a new start time and check suppression for the opposite purpose. Require the same private row, attempt count and cooldown deadline with no extra send. No database restart is implied.
4. With the existing local database identity, psql and anon settings, set `B2_LOCAL_NATIVE_OTP_PROOF=1` for this run only. Run `node --test --test-reporter=tap experiments/task06i/b2-offline/native-otp.integration.test.mjs`. The runner needs no service key. Allow about twelve minutes. It uses synthetic private ledger clocks and real elapsed provider time. Six Mailpit messages cover signup and recovery on separate in-window and expired challenges. Each code is submitted once. Only aggregate outstanding-token counts are read from Auth. No guessing or replay against the provider.
5. Require seven passes with zero skips, an independent privilege and identity readback, and the separate restart observation. A generic acknowledgement or gateway denial cannot establish a provider control. Keep sanitized results privately. Verify the same daemon, full IDs, labels, images, exclusive mounts and private network before scoped disposal. Verify no project resources remain. Never prune shared resources.

## Native broker lifecycle test

For the disposable native broker run, apply [the broker fixture](../native-broker.local-fixture.sql) after the base prototype schema and before starting dependent services. Keep the original approved image pins and the same isolated network. Add these settings to the existing synthetic environment.

~~~text
B2_LOCAL_NATIVE_BROKER_MODE=1
B2_LOCAL_DISABLE_SIGNUP=false
B2_LOCAL_OTP_TEMPLATE=http://functions:9000/b2-auth/native/otp-template
~~~

Set the server environment variable B2_LOCAL_NATIVE_SEAL_KEY to a fresh cryptographically random 32-byte value encoded as 64 lowercase hex characters. The native broker uses the private Auth service for credential mutations and synthetic Mailpit delivery. The local app selects this broker with EXPO_PUBLIC_AUTH_MODE=local-native-b2 and the existing loopback URL and public anon key. Device-store acceptance is separate.

Use the current B2 opt-in database and provider settings, then run the targeted suite. Its independent readback expects two additional private tables.

~~~powershell
node --test experiments/task06i/b2-offline/native-auth-broker.integration.test.mjs
~~~

Credential workflows keep only a short-lived sealed access token. Completion removes the ciphertext and revokes its provider session. The fixture installs a local pg_cron job that clears up to 100 expired verified workflows each minute. It clears sealed credentials and handle digests. Provider logout is separate. Complete exclusive Compose disposal to remove the scheduled job and all synthetic provider state. Resume an abandoned confirmed signup via the existing recovery flow with a fresh provider verification. Operator reconciliation of quarantined workflows remains acceptance work.

## Profile eligibility fixture

For the local profile experiment only, also apply `native-profile.local-fixture.sql` after the native broker fixture and before REST startup. Run `node --test experiments/task06i/b2-offline/native-profile.test.mjs experiments/task06i/b2-offline/native-profile.integration.test.mjs` with the existing opt-in provider and database identity settings. A skip is not provider evidence. Never apply this fixture to hosted or production databases.

The setup API returns the first missing cloud field and keeps mobile optional. Each save and completion has a caller-generated operation UUID. If a response is uncertain, use the operation readback endpoint with that UUID before retrying. The record is scoped to the authenticated provider UUID; each request also requires a currently validated and privately admitted provider session. The protected fixture is unavailable when resource mode is off; when enabled, it checks admission, revision, restriction and eligibility. It does not open Home or establish device key or encrypted-store readiness. The local fixture's sex values and mobile format are provisional; they are not production policy.

## Protected resource fixture


For the separate disposable resource slice, apply `native-resource.local-fixture.sql` after the profile fixture and before REST startup. Enable `B2_LOCAL_RESOURCE_MODE=1` and supply `B2_RESOURCE_BROKER_KEY` only to the local Edge server: a synthetic, short-lived local JWT signed with the disposable stack's JWT secret whose exact role is `b2_resource_broker`. Never use an anon or service-role credential for this key, print it, or place it in tracked configuration. Keep the mode unset or `0` for the earlier broker/profile-only run. Run `native-resource.test.mjs` and the opt-in `native-resource.integration.test.mjs` with the existing B2 database identity and provider settings. The resource role is restricted to fixed resource RPCs; direct access and effective role grants need runtime verification. This fixture does not authorize hosted rollout or device-store access.

## Optional protected Storage fixture

The owner approved the [Storage v1.98.7](https://github.com/supabase/storage/releases/tag/v1.98.7) image selected by [self-hosted/v0.8.6](https://github.com/supabase/supabase/blob/self-hosted/v0.8.6/docker/docker-compose.yml#L333) on 2027-01-01. [Docker Hub tag metadata](https://hub.docker.com/v2/repositories/supabase/storage-api/tags/v1.98.7) identifies the linux/amd64 digest in [compose.storage.yaml](compose.storage.yaml). Publisher namespace and digest were checked. No independent publisher signature attestation is claimed.

1. Reuse the six approved pins, official base, Kong overlay and B2 overlay. Append the Storage overlay last and select profile `b2-storage` only. Keep pull policy never after checking all seven cached digests. Reject extra services, changed daemon, occupied names, ports or volumes, any Storage/DB port publication, unexpected networks or dependencies, image transformation or S3 protocol. Only DB is a Storage dependency. The Storage volume belongs exclusively to this project.
2. Set the resource and native modes as above. Supply separate short-lived synthetic local JWTs to Functions only under `B2_STORAGE_BROKER_KEY` (role `b2_storage_broker`) and `B2_STORAGE_IO_KEY` (role `b2_storage_io`). The first may invoke the fixed mapping RPC. The second uses object policies inside Storage. The upstream service needs disposable signing, service and DB credentials. Never use hosted credentials or export secrets or effective config.
3. Initialize DB, Auth and the four fixtures through the resource fixture. Start Storage on its private network. Use the service's internal API once to create the empty private bucket `b2-synthetic` with versioning disabled, file size limit 4096 and only `application/octet-stream`. Apply [the SQL fixture](../native-storage.local-fixture.sql) before REST, gateway and Functions startup. Verify database identity, RLS, bucket settings, grants, labels, bindings and mapped volumes. Kong's existing Storage route must deny clients access to the protected objects.
4. With the same local provider and database opt-in variables and `B2_LOCAL_STORAGE_MODE=1`, run `node --test experiments/task06i/b2-offline/native-storage.integration.test.mjs` on an exclusive fresh stack. The test temporarily blocks finalization in the private operation ledger to exercise recovery after actual IO. Require no skips. Save sanitized totals and independent readback privately.
5. Verify the mapped objects are gone via the catalog. Compare full container IDs, pinned images, daemon, project labels, one private network and four exclusive volumes against the fresh inventory. Tear down only this verified set and its generated env file. Verify absence. On unexpected ownership, stop and reconcile before removing anything. Never prune shared resources.

All four endpoints are POST JSON under `/native/storage/`. Upload accepts a lowercase UUID `operationId`, a synthetic sample A or B and an integer size of 1–4096. The broker generates and streams only those test bytes. Download takes an empty object. Cleanup and operation readback each take an operation ID. One live object per account, no arbitrary file, key, signed URL or overwrite.

The reservation and catalog readback transactions are separate from Storage IO. After any uncertain response, restore current access and use the same ID with `operation`. A missing receipt gives no proof of failure. A pending operation stays quarantined until a matching catalog outcome is observable or the exclusive stack is disposed. Never retry a write blindly. Completed receipts are historical. A removed catalog row does not prove physical erasure. An admitted stream can finish during external revocation. Subsequent requests always revalidate. Home and device-store readiness remain separate.
