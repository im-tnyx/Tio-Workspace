# Commit guard provenance feasibility result

Disposition is **REJECTED — required security invariant cannot be established** for the proposed guard using unmodified GoTrue v2.199.0 and the current Admin integration.

## Tested boundary

Owner approved temporary diagnostic triggers only in the disposable B2 Compose environment. Proposal source HEAD was a82bf9517cc31c1016d8a95e419f419263eb2aa3, baseline main 936bb9ecebbfb8ce813bcf0229ec32ecbe8e4f6b. The new opt-in diagnostic is [provenance.test.mjs](provenance.test.mjs). No complete guard was built.

The original six approved image digests were reused. Provider base was self-hosted/v0.8.6 and Auth v2.199.0. Unmodified Auth source resolved to 0725a1d90cd9fbbb2a26f3baf18afd400a436f66.

## Observations

One Node diagnostic passed, with zero failures and skips. This PASS confirms observation of a rejected prerequisite.

| Observation | Result |
|---|---|
| Intended Admin update with synthetic operation/request headers | HTTP 200 |
| Competing Admin update with the same ordinary metadata marker | HTTP 200 |
| Provider transactions | 2 |
| Immediate and deferred observations | 4 total |
| Database current_user and session_user | supabase_auth_admin for both calls |
| request.jwt.claims, request.headers and b2.operation | Absent/empty for both calls |
| Deferred final operation markers | Same for both transactions |
| Private schema readback | Five tables, RLS enabled, anon/authenticated direct SELECT denied |
| Published endpoints | Gateway 127.0.0.1:55821 and synthetic Mailpit UI 127.0.0.1:55824 |
| PostgreSQL published | No |
| Network | Six services on the dedicated B2 bridge |
| Final disposable inventory | Zero containers, volumes and networks |

Triggers recorded context-presence booleans and non-secret operation markers only. Both passwords were written through the provider Admin API to one fresh synthetic account. No hashes, credentials, request headers or claim contents were recorded. Trigger functions were security invoker. Grants were limited to diagnostic schema USAGE and table INSERT for the provider database role. Both triggers and their schema were dropped before exclusive Compose cleanup. Synthetic environment and source scratch cleanup was verified separately.

## Source evidence and conclusion limits

The [Admin handler](https://github.com/supabase/auth/blob/0725a1d90cd9fbbb2a26f3baf18afd400a436f66/internal/api/admin.go#L196) stores the password before updating app metadata in the same transaction. [Admin authorization](https://github.com/supabase/auth/blob/0725a1d90cd9fbbb2a26f3baf18afd400a436f66/internal/api/auth.go#L79) authenticates the Admin role. [Transaction and context wrappers](https://github.com/supabase/auth/blob/0725a1d90cd9fbbb2a26f3baf18afd400a436f66/internal/storage/dial.go#L357) install no operation-specific SQL identity in the inspected path. WithContext carries tracing context.

Transaction and backend IDs identify executions but do not prove OTP authority authorized the mutation. Ordinary metadata, an active ledger entry and final-state matching do not supply that proof. The two calls have different immediate marker history, so the experiment does not claim that every database observation is identical. It demonstrates missing authenticated operation context and the same deferred final marker. Caller-selected HTTP headers would still need authentication even if propagated.

This rejects the assessed pinned integration. It does not prove universal impossibility for future provider extensions. Full guard concurrency, rollback, lifecycle and maintenance acceptance was not attempted after this decisive gate failed. Completed PR #70/#71 suites were not repeated.

## Smallest change for owner decision

Recommend a product-contract amendment accepting provider-native email-ownership enrollment/recovery authority if retaining the present managed Supabase interface is the priority. This replaces the stronger requirement that every password commit atomically consume the Tio UUID/email/purpose/lifecycle grant. It requires explicit acceptance of native OTP session and password-update capabilities. Server-side handling can keep temporary provider sessions out of the Tio client and retain explicit Tio password sign-in, but cannot exclude native endpoint use by another client. These are proposed changes requiring owner risk acceptance, not an implemented resolution.

Same-UUID installation binding and the accepted password policy remain requirements for a subsequent design. Their complete compatibility with a native flow must be assessed under separate authorization. Product acceptance would revise the failed requirement, rather than prove the original invariant.

If every existing invariant is retained, the necessary provider change is a supported primitive that atomically consumes unforgeable authorization bound to UUID, verified email, purpose and lifecycle revision. The pinned Supabase interface lacks it. Any replacement must demonstrate this capability before selection, and a provider UUID change would require a separately approved local-data continuity design. No further speculative guard iteration or indefinite upstream wait is recommended.

## Review and gates

Independent read-only security reviewer provenance_feasibility_review checked the source and retained runtime output and passed rejection at the first gate. No blocking diagnostic finding remained. The reviewer explicitly limited the result to this protocol and required the immediate-marker-history caveat above.

P1 OPEN, Issue #63 OPEN/BLOCKED, B1 BLOCKED/FROZEN, hosted evidence 5/18, production Auth STRICT NO-GO.
