# B2 provider identity binding and recovery sessions

Implementation owner and last change author: Codex root. Baseline and verified PR #70 squash: 05275c66292f05b0b6796a5501a0331684001c41. Existing [PR #70](https://github.com/im-tnyx/Tio-Workspace/pull/70) item read back Verification / Local / Offline Verified. Temporary approval variable still present at readback; removal belongs to the owner. Required approval count zero is intentional. [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63) remains open and blocked.

## Identity decision required

The local adapter now requires the UUID and normalized email returned by the lookup to match the claimed operation, and requires an explicit boolean lifecycle marker for enrollment and recovery. Completion requires the provider to return the completed marker. The gateway fixes purpose by route and the ledger claims and fences an operation before dispatch. An uncertain outcome is quarantined. A provider change after the lookup can still invalidate the grant before the write.

The [Compose pin](https://github.com/supabase/supabase/blob/self-hosted/v0.8.6/docker/docker-compose.yml) selects GoTrue v2.199.0. Its [AdminUserParams and adminUserUpdate](https://github.com/supabase/auth/blob/v2.199.0/internal/api/admin.go) address a user by UUID. Email and metadata parameters are replacement values. The update handler exposes no expected email, expected lifecycle, version or conditional request check. Native Auth has a [separate user update handler](https://github.com/supabase/auth/blob/v2.199.0/internal/api/user.go). Admin operations and privileged application/database writers do not have to participate in the gateway ledger. No all-writer invariant has been established.

**P1 remains blocked.** Keep the current adapter local-only. The smallest architecture decision is whether to require upstream support for an atomic identity/version precondition on managed password updates before enabling this path. An alternative needs independently evidenced, provider-supported enforcement at the write boundary for *all* identity and lifecycle writers, including native, Admin, and privileged paths, with lifecycle transitions and single-use operation authorization ordered against the same write. Application-side serialization alone cannot supply that guarantee.

## Recovery evidence

In the pinned [Admin handler](https://github.com/supabase/auth/blob/v2.199.0/internal/api/admin.go), password change calls UpdatePassword with a nil session ID. The [user model](https://github.com/supabase/auth/blob/v2.199.0/internal/models/user.go) invokes Logout for all sessions in that transaction. The [Auth request validator](https://github.com/supabase/auth/blob/v2.199.0/internal/api/auth.go) looks up the JWT session ID. These are source observations. The local regression now requires:

- Reset returns exactly completion and the same UUID, with zero provider sessions before explicit sign-in. Replaying the recovery grant fails.
- Old password receives invalid_credentials; new password opens a session for the same UUID.
- New access token succeeds at Auth user lookup. Old token has a positive lifetime of at most 300 seconds and is unexpired when Auth rejects its removed session. Refresh must return a specific token/session rejection.
- Data API, Storage and protected Edge consumers still need separate authenticated positive controls and denial of the old token on actual protected resources. A signed bearer can remain cryptographically valid until expiry. Private RPC denial and a public OTP Edge response do not establish protected-resource revocation. Storage is disabled in the approved local Compose overlay.

The deterministic B2 suites passed 24/24. Development client Auth tests passed 14/14. On this branch the provider suite skipped because the disposable Compose runtime was absent. The historical PR #68 PostgreSQL and provider receipts remain in their original task. No runtime or endpoint acceptance is inferred from those results. B1 BLOCKED/FROZEN, hosted evidence 5/18, production Auth STRICT NO-GO.

One bounded execution request: bring up only the existing approved disposable B2 Compose stack with its pinned images and existing local test inputs, run the existing local provider suite once and capture sanitized results. Keep protected consumers outside that stack explicitly unverified.
