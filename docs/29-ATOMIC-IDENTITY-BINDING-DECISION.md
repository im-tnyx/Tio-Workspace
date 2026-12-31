# Proposed ADR — Atomic password authorization at the provider commit boundary

Status is PROPOSED, pending owner approval of a changed database trust boundary. This decision does not implement the control or close P1. Baseline is PR #71 squash 936bb9ecebbfb8ce813bcf0229ec32ecbe8e4f6b. Architecture assessment date is 2026-12-31.

## Recommendation

Retain managed Supabase conditionally and investigate a database commit guard that makes the provider's password transaction consume an exact, single-use private authorization. This is the smallest concrete architecture extension identified. It requires a separately approved exception for narrowly scoped guard triggers on provider-managed Auth tables. No trigger, migration, provider change or password-hash write is included here.

There is no demonstrated supported and enforceable solution using the currently allowed managed API and hook surface. The proposed guard is an engineering hypothesis with a bounded rejection gate. Supabase's documented signup-profile trigger establishes that triggers can run on auth.users. It does not establish support for an authorization constraint on password updates. Managed hosting support and upgrade safety remain unverified. Obtain a provider support determination and a separate local prototype result before selecting it for implementation. If either rejects the control, reject this proposal and return a concrete owner decision on changing the managed provider or the product contract. Do not wait indefinitely for a new upstream endpoint.

## Required contract

The authorization tuple is exact provider UUID, normalized verified email, purpose, lifecycle revision, unique operation ID, expiry and single-use state. Enrollment requires provisional lifecycle and recovery requires password-complete lifecycle. A changed email or lifecycle revision invalidates the tuple even if later changed back. Email comparison follows the existing contract.

The verified account UUID remains the same throughout enrollment and recovery and remains the local installation binding. Preserve ADR-017's exact password input, 8–64 Unicode code points and 72 UTF-8 byte maximum, with no new restriction on existing-account sign-in. OTP limits and route-bound purpose remain as accepted. Recovery creates no client session and returns to explicit password sign-in. Lost results remain fenced and quarantined until read-only reconciliation can identify an already committed authorization, without issuing another password write.

See [ADR-017 and compatibility refinement](09-DECISIONS.md), [OTP lifecycle](27-OTP-FIRST-AUTH-LIFECYCLE.md) and [PR #71 task evidence](../.ai/tasks/auth/b2-provider-session-security.md).

## Provider compatibility assessment

| Candidate | Evidence and contract result | Disposition |
|---|---|---|
| Admin update with expected identity/version | v2.199.0 AdminUserParams has replacement email and metadata fields. No expected UUID/email/lifecycle revision predicate is carried into the password write. The password is addressed by UUID, while application lifecycle remains outside that transaction. | Supported API, insufficient atomic authorization |
| Repeated GET, response validation, quarantine or gateway lock | No provider transaction covers the application read and subsequent Admin write. Privileged and native writers do not participate. Quarantine contains uncertainty after an outcome. | Rejected as race closure |
| Immutable email enforced in application code or dashboard convention | Native user update and Admin update both expose identity mutation. Application writers and the database owner are additional authorities. A setting or convention has not established an all-writer invariant. | Rejected without write-boundary enforcement |
| Existing Auth hooks | Password verification hook runs on password sign-in. Before-user-created and token hooks have different transaction events. None of the documented hooks offers a pre-password-update expected identity/lifecycle contract. | Supported hooks, insufficient |
| Provider-native verifyOtp followed by updateUser | Verification issues a session, then a separate password mutation occurs. Keeping tokens on the server avoids a client session but does not atomically check the private lifecycle or consume a Tio purpose grant at the password write. A client reaching the native endpoint can also bypass the Tio gateway. | Rejected under current contract |
| Native invite verification password branch | signupVerify generates an inaccessible temporary password for an invited user without one. VerifyParams has no supplied new-password field. | Rejected as enrollment primitive |
| Secure email change, reauthentication or MFA | These protect specific native flows. They do not correlate an Admin write with the private OTP operation and revision. | Insufficient |
| Proposed transaction commit guard | Uses PostgreSQL constraints/triggers to roll back a provider transaction unless the exact private authorization is consumed with identity and lifecycle checks. No application hash assignment. | Recommended investigation, provider support and feasibility unverified |

Pinned source evidence is [Admin handler](https://github.com/supabase/auth/blob/v2.199.0/internal/api/admin.go), [user update](https://github.com/supabase/auth/blob/v2.199.0/internal/api/user.go), [verification](https://github.com/supabase/auth/blob/v2.199.0/internal/api/verify.go) and [user model](https://github.com/supabase/auth/blob/v2.199.0/internal/models/user.go). Admin password update and subsequent app-metadata update are inside one db.Transaction, but password storage precedes metadata storage. An immediate password trigger cannot assume the new operation marker is already visible. PostgreSQL supports deferred constraint triggers, but their event row images and WHEN filtering are captured at the original event. A future guard must deliberately obtain the correct transaction-final state and cannot treat NEW as an automatically refreshed row. See [PostgreSQL 17 constraint triggers](https://www.postgresql.org/docs/17/sql-createtrigger.html).

Official documentation covers [Admin update](https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid), [hooks](https://supabase.com/docs/guides/auth/auth-hooks), [OTP verification](https://supabase.com/docs/reference/javascript/auth-verifyotp), [Postgres triggers](https://supabase.com/docs/guides/database/postgres/triggers) and [managed Auth data](https://supabase.com/docs/guides/auth/managing-user-data). The latter documents a signup-profile trigger and warns that managed objects beyond primary keys may change. This assessment infers no password-guard support guarantee from that example.

## Proposed write boundary and trust model

The following describes acceptance requirements for a future prototype, not an implemented protocol.

1. Keep the challenge, operation ledger and authoritative lifecycle in a private schema. Bind every operation to the tuple and monotonic revision. Client-controlled metadata is never authority.
2. Have the provider API calculate and store the password. Record password-changing transactions at the database boundary without reading hash values into application responses or logs. Check a provider transaction's final state using a deferred constraint guard, because Admin metadata is updated after password storage. Merely updating an operation marker in a later HTTP request is forbidden.
3. In the same transaction, lock the exact identity and lifecycle, validate the expected email and revision, consume one matching operation and advance its authoritative lifecycle/receipt. Any failure rolls back password, session revocation and grant consumption together. Preserve the single-use ledger across processes and restarts.
4. Identity changes, deletion/recreation and lifecycle writers must acquire the same database authorization locks and invalidate outstanding revisions. Either serialize these changes with the password transaction or reject them. Cover updates to auth.users, email identities and authoritative lifecycle, including identity linking and provider maintenance paths. A stale GoTrue object must not restore an older email or revision.
5. An operation marker alone is insufficient authorization. A native password update, unrelated Admin update, stale persisted marker or concurrent privileged application write must never borrow an active operation. The prototype must establish transaction-local provenance for the intended Admin call, including two competing writes for the same UUID. The current Admin API has no documented request-to-database capability channel. If the final-state/metadata mechanism cannot prove that provenance, reject the guard design. Do not grant access to clients or expose a capability in a JWT.
6. Handle initial Admin creation and provider-generated provisional passwords separately from enrollment. Recognize provider rehash/encryption maintenance without silently permitting password replacement. Restrict identity/lifecycle writes and function execution by database role. No blanket service-role bypass.
7. Treat the database owner, DDL authority and provider operator as the trusted computing base. Such authorities can disable triggers. Enumerate their maintenance access and expected operational controls rather than promise enforcement against a malicious owner.

This enlarges the trusted computing base beyond the current gateway and application schema to custom authorization code executing inside provider transactions. Availability failures can block Auth globally. Additional lock ordering can deadlock. Provider upgrades can change columns, SQL statement ordering, session behavior and maintenance writes. These are material costs requiring explicit owner approval.

The native PUT denial demonstrated in PR #71 came through the local Kong deny route. Managed Supabase's direct Auth URL remains independently reachable. That local result does not establish native password-update exclusion on a hosted project. A future database guard must reject the direct path itself.

## Local feasibility and implementation gate

No new runtime prototype ran. Implementing the proposed guard would modify provider-managed Auth internals, which this task prohibits before approval. Repeating existing Compose recovery tests would not evaluate the missing commit control. The source assessment establishes transaction ordering, not local feasibility or hosted support.

The next bounded owner decision is whether to authorize an isolated, non-deployable prototype of the database commit guard, with all existing security requirements retained. Use the existing B2 Compose tooling and private image manifest. Begin with call-provenance feasibility. Abort that candidate if the pinned unmodified Admin API cannot bind exactly one intended write to one authorization. A standalone toy-table transaction or metadata-only demonstration cannot pass that gate.

Only after that gate passes, test two actual concurrent provider connections for email change, lifecycle change, ABA identity revision, delete/recreate, wrong UUID/email, wrong purpose, expired/replayed grants, simultaneous enrollment/recovery, two Admin writes, native password update, direct privileged DML, missing marker, lost response and provider maintenance. Require database state assertions proving that every rejected transaction leaves the prior password/lifecycle intact. Use existing tools and synthetic data. Preserve current password and no-client-session contracts.

Seek explicit provider support confirmation covering the proposed managed objects, upgrades, trigger privileges and rollback. Neither a local PASS nor a general trigger example substitutes for that confirmation. If support or provenance fails, record a final rejection and require a separate owner-approved provider/contract decision before implementation. This is a finite feasibility gate with named failure conditions.

## Evidence and release gates

Supported primitives are the Admin API and PostgreSQL transactions/triggers. The proposed combined control is neither locally demonstrated nor hosted-approved. PR #70 and PR #71 evidence remains preserved. PR #71's local Auth endpoint recovery/session results remain valid for its identical tested source, and do not prove protected Data API, Storage or Edge revocation.

P1 stays OPEN. Issue #63 remains OPEN/BLOCKED. B1 remains BLOCKED/FROZEN. Hosted evidence stays 5/18. Production Auth remains STRICT NO-GO. No changed production trust model, provider internals, deployable migration or hosted operation is authorized by merging this decision document.

Rollback is withdrawal of this proposal. Future guard rollback requires an Auth maintenance window and fail-closed shutdown of password mutations before removing enforcement.
