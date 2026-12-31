# Isolated provenance diagnostic

This directory contains a rejected feasibility experiment, not application code or a deployable migration. Read [RESULT.md](RESULT.md) first.

Use only the existing approved [B2 Compose procedure](../b2-offline/local-compose/OWNER-RUN.md) with the original private image manifest, fresh synthetic inputs and the current source checkout. Keep the existing configuration, network, port, database-identity and cleanup checks. At the diagnostic invocation step, use this file instead of the completed provider integration suite.

The existing B2 opt-in environment must include B2_LOCAL_API_URL, B2_LOCAL_SERVICE_KEY, B2_PSQL_COMMAND, B2_PSQL_ARGS_JSON and B2_EXPECTED_SYSTEM_IDENTIFIER. The SQL transport arguments must target the dedicated tio-06i-b2-local-db container. These values stay local and are never recorded in repository files.

Run from the repository root after those preconditions are verified.

~~~powershell
node --test experiments/task06i/b2-commit-guard/provenance.test.mjs
~~~

A missing environment produces an explicit skip. This experiment creates narrowly scoped temporary observation triggers, a diagnostic schema and one synthetic provider account. The trigger/schema cleanup runs in a finally block. Always complete the runbook's exclusive disposal of the experiment's containers, volumes and network, even after a diagnostic failure. A skipped run provides no feasibility evidence.
