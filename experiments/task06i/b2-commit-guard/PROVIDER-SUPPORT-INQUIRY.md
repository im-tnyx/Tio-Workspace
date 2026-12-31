# Draft provider support inquiry

Prepared for owner review. No inquiry has been sent.

We evaluated a password enrollment/recovery authorization guard on local GoTrue v2.199.0. The candidate was rejected because the inspected Admin path exposed no authenticated operation-specific context to database triggers.

Does a supported API atomically bind Admin password mutation to expected user UUID, verified email, purpose, application lifecycle revision and single-use authorization? Does any supported request-to-database mechanism carry authenticated per-operation provenance beyond caller-selected headers or ordinary metadata?

Are customer-owned immediate/deferred authorization triggers on auth.users or related Auth tables supported in managed hosting? Which roles may create and execute them? Which password rehash, provider maintenance and schema-upgrade paths must they accommodate, and what compatibility guarantees apply?

Please clarify failure/availability implications, trigger privilege constraints, upgrade testing obligations and a supported fail-closed rollback procedure. We understand generic PostgreSQL triggers and signup-profile examples do not establish support for this authorization control.

This inquiry contains no project identifiers, credentials or account records.
