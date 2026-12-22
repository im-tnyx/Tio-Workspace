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

- Use a dedicated disposable project and the official base matching the overlay. Supply pinned images, unique resource names and synthetic credentials through the local environment. Keep effective configuration and secret values out of repo files and logs.
- Check the effective Compose configuration and actual bindings. Publish only the gateway and Mailpit UI on IPv4 loopback. Keep PostgreSQL unpublished and internal services on the isolated project network.
- Initialize the database and required private schema before dependent REST services. Apply schema.prototype.sql only to the verified disposable B2 database with its appropriate provider initialization. Reuse an existing initialized test database only after verifying its identity and schema.
- Keep the local Edge handler and its server credentials inside the isolated stack. Test mail is fake. Inspect the integration test files for their opt-in settings and identity checks.
- The development app accepts only the loopback API and a local public anon key in explicit local development mode. Run device tests with the approved local bridge. Regular release builds retain the preview.

Use the [B2 review record](../../../../.ai/tasks/auth/local-20261204-task06i-b2-offline-auth.md) for the scope and tested results. Hosted integration, database deployment, real email and release activation require their own approvals.
