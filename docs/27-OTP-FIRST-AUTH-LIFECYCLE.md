# Unified Auth and OTP-first signup lifecycle — Phase 1.2 design contract

**Status:** Owner-selected unified Auth UX (2026-11-17) and proposed security architecture. **BLOCKED for production implementation** on direct Auth password mutation, hosted email delivery and unproven abuse controls. No table, policy, Auth setting or app flow is deployed by this document.

[← Auth security](04-AUTH-AND-SECURITY.md) · [ADR-017](23-INPUT-LIMITS-OTP-AND-FUTURE-MEMBERSHIP.md) · [Proposed ADR-019](25-MINIMAL-CLOUD-PROFILE-AND-LOCAL-ONBOARDING.md) · [Tests](08-TEST-PLAN.md)

## Owner-approved delivery stages — 2026-12-14

The owner authorized starting development-build integration in the existing UI after reviewing the two-stage proposal. These are delivery stages within the fixed Master Roadmap, not replacement roadmap phases or B1 acceptance.

| Delivery stage | Scope and acceptance | Activation boundary |
|---|---|---|
| 1 — Development build | Connect the existing Sign Up, Sign In and Forgot Password presentation to the isolated local B2 provider using synthetic accounts and fake email. Verify signup/enrollment, password sign-in, recovery/reset, session handling and generic errors on an emulator/native build. Preserve screen order, layout, keyboard behavior and navigation. | Explicit local configuration and a development-build guard are both required. Release builds retain the preview behavior. Authentication alone never authorizes protected Home or local workout data. |
| 2 — Release activation | Complete B1 security acceptance, remaining hosted-provider and email gates, approved deployable database/Edge changes, protected same-UUID installation binding and encrypted-store readiness, native session/offline/negative tests, and independent security review. | PENDING. Requires separate bounded owner authorization for hosted changes, email integration and release activation; development approval grants none of these. |

For the approved B2 integration, OTP verification yields a short-lived purpose-bound server grant, **not a client Auth session**. The grant stays in memory and is discarded on identity/purpose change, Back, exit or restart. Trusted server enrollment consumes the signup grant; only subsequent explicit password sign-in establishes the client session. Recovery consumes a separate recovery grant, creates no session and returns to Sign In with Email prefilled. Existing sessions must be cleared after successful recovery. No native client signup/OTP/password-mutation path substitutes for these controlled endpoints.

The earlier native `verifyOtp` session model below describes historical PoC behavior and is superseded for this B2 integration. Preserve its findings and all server eligibility, single-account, encrypted-data and production security gates. Postman is optional manual API tooling; existing automated tests and actual app/device validation remain the acceptance evidence.

## Evidence and fixed behavior

The isolated Task 02 PoC used Supabase CLI 2.121.0, supabase-js 2.119.0 and Mailpit: 15/16 core checks passed. `signInWithOtp` delivered a six-digit token; `verifyOtp` returned a session; `updateUser({ password })` set a password; password sign-in succeeded; invalid, replayed and 605-second-old codes failed with a 600-second setting. A disposable RLS fixture blocked protected rows until server-owned activation. **The failed check matters:** OTP sign-in to an already password-enabled account followed by direct `updateUser({ password })` replaced its password. Five invalid OTP attempts did not block the valid code. This is local evidence only; no hosted or device test ran. Task 01 and Task 02A were feasibility/readiness work, not Auth implementation approval.

Owner-selected routes:

The existing Expo preview already uses one shared presentation with mode-specific content and two lightweight routes. Preserve its current Sign Up/Sign In headings and helper text, typography, spacing, Email/Password fields, keyboard/focus timing, Header/Back, persistent footer/Continue, accessibility and small-screen behavior. **Sign Up** initially shows Email only, then Continue opens OTP; Password appears only after successful verification. **Sign In** initially shows Email only; Continue reveals Password while retaining Email and keyboard behavior. The selected route/mode controls this transition; no unauthenticated account-existence lookup or automatic mode switch is permitted. **Forgot Password** retains its preview behavior and text, separate from normal Sign In. This is approved UX policy, not authorization to modify TS/TSX or a claim of working Auth.

- **New account:** Email → six-digit OTP → Password → Account Setup (Username required, Mobile optional) → Name → DOB → Sex → Units → Height → Current Weight → Activity Level → Goal → Final Setup → Home.
- **Existing server-eligible account:** Email → Password → `signInWithPassword` → trusted server eligibility → protected same-UUID device-local readiness → Home. The Email field remains visible when Password appears after Continue. Normal Sign In sends no OTP and never calls `updateUser({ password })`. On a fresh installation, resume local setup or a separately verified matching restore. Keep the same Supabase UUID and the single installation binding.
- **Password not yet set:** A provisional Supabase Auth row/session is not a completed Tio account. On return, require Email → a fresh OTP → initial Password; do not restore a password-pending screen from a persisted session. If the same provisional UUID still exists, securely re-verify and enroll its first password without duplicating the identity. If server cleanup safely removed it, begin fresh signup with a new UUID. Never re-enroll a password-complete account.
- **Password complete, mandatory cloud profile incomplete:** Email → Password authentication (or valid persisted same-user session) → resume the first missing Username, Name, DOB or Sex stage. Keep the UUID, deny Home and protected local binding, and do not restart completed stages.
- **Mandatory cloud profile complete, fitness inputs incomplete:** During uninterrupted first setup, continue Units → Height → Current Weight → Activity Level → Goal → Final Setup in order. After an interruption, a valid same-account session may enter Home **only after** server eligibility and protected same-UUID local binding, key and encrypted-store safety checks pass. The Profile-screen completion pill resumes missing local fitness inputs; no missing value is treated as saved.
- **Normal reopen after password completion:** a valid persisted same-user session bypasses unnecessary Sign In. Previously authorized locally bound users may use encrypted local workouts offline under [ADR-011](18-OFFLINE-SESSION-STATE-MACHINE.md); an online server request still needs fresh server authorization.

## Two independent eligibility gates

**Server account eligibility** is keyed by immutable `auth.users.id` in a private, non-client-writable lifecycle record or equivalent trusted server-owned state. Only independently verified server facts may advance it: OTP verification, trusted initial password-enrollment acknowledgement and validated required cloud profile. The exact schema, transaction boundary and profile privacy policy need separate approval. `auth.users.encrypted_password` presence/length and `user_metadata` are **not** completion evidence; the PoC found a 60-character hash even for OTP-only accounts. A client-supplied stage, email, JWT `user_metadata`, `local_complete` or navigation flag cannot advance server eligibility.

**Device-local Home safety** is separate from **fitness-profile completion**. The device gate must verify the protected binding to the same UUID, usable OS-protected key, encrypted local database initialization/unlock and a durable local safety record. This safety record is not a client-supplied cloud authorization claim; the server cannot independently verify it and it must never promote server eligibility or grant cloud access through RLS. Full fitness completion additionally requires durable saved Units, Height, Current Weight, Activity Level and Goal plus a distinct completion marker. During uninterrupted first setup, the fixed Final Setup sequence remains the path to Home. On an authenticated return after the mandatory cloud profile is complete, Home may open with missing fitness inputs only after server eligibility and device-local safety pass; actions needing missing values must ask for them. A fresh installation requires safe same-UUID local initialization or separately verified matching restore before Home and must never claim the old workout history was recovered.

| State | Trusted evidence | Permitted operations | Denied |
|---|---|---|---|
| `UNVERIFIED` | No successful server OTP verification | Request/resend OTP subject to provider limits | Protected cloud rows, local binding/Home |
| `EMAIL_VERIFIED_PASSWORD_PENDING` | Provisional verified Auth UUID and trusted initial-enrollment record; no completed Tio account | Initial password enrollment **only through a separately verified controlled mechanism** within the owner-selected cleanup window; on return require fresh Email + OTP | Protected cloud rows, local binding/Home, arbitrary profile activation or persisted-session-only resume |
| `PASSWORD_COMPLETE_PROFILE_PENDING` | Trusted server acknowledgement of first password enrollment | Save/resume approved private required profile fields | Protected workout/activated cloud resources, local Home |
| `SERVER_ELIGIBLE` | Required private profile validated and server-owned activation protection durably recorded | Own authorized cloud profile; attempt same-UUID local binding/setup | Other users' cloud resources; Home without local readiness; silent password replacement in normal Sign In |

`SERVER_ELIGIBLE` is protected from abandoned-signup deletion even if local onboarding is unfinished. An offline client cannot newly establish server eligibility. Cloud RLS uses `auth.uid()` and current server-owned eligibility/ownership only; it neither reads nor trusts device-local completion. Cloud profile fields, avatar/storage, device snapshot and server-owned `FREE` entitlement remain **ADR-019 proposals**, not approved schema or live data.

| Device-local state | Protected evidence | Home result |
|---|---|---|
| `LOCAL_UNBOUND` | No protected binding/database for the server UUID, including a fresh installation | Deny; begin authorized local setup or separately verified matching restore |
| `LOCAL_SAFETY_PENDING` | Missing or unverified same-UUID binding, protected key, encrypted store or durable safety record | Deny; initialize/verify safely or use a separately verified matching restore |
| `LOCAL_SAFE_FITNESS_PENDING` | Same-UUID binding, key, encrypted store and safety record verified; required local fitness value(s) or distinct completion marker remain unverified | Deny during uninterrupted first setup; on valid same-account return permit Home with Profile-screen completion pill, subject to server eligibility/session policy and missing-value action gates; never show false 100% |
| `LOCAL_READY` | Same-UUID safety verified and all required local fitness values plus distinct completion marker durably verified | Permit with server eligibility and current session/offline policy |
| `LOCAL_LOCKED` / `ACCOUNT_MISMATCH` | Logout, confirmed invalid session, missing key or another UUID | Deny; retain ciphertext, require same-account recovery |

```mermaid
stateDiagram-v2
    [*] --> UNVERIFIED: new email
    UNVERIFIED --> EMAIL_VERIFIED_PASSWORD_PENDING: verifyOtp / same UUID
    EMAIL_VERIFIED_PASSWORD_PENDING --> PASSWORD_COMPLETE_PROFILE_PENDING: trusted initial enrollment acknowledged
    PASSWORD_COMPLETE_PROFILE_PENDING --> SERVER_ELIGIBLE: required cloud profile validated / server protection recorded
    SERVER_ELIGIBLE --> SERVER_ELIGIBLE: password login or valid persisted session; password unchanged
    EMAIL_VERIFIED_PASSWORD_PENDING --> EMAIL_VERIFIED_PASSWORD_PENDING: return before cleanup / fresh Email + OTP verification
    EMAIL_VERIFIED_PASSWORD_PENDING --> [*]: approved server cleanup after target and final safety preflight
    PASSWORD_COMPLETE_PROFILE_PENDING --> PASSWORD_COMPLETE_PROFILE_PENDING: interrupted resume
    SERVER_ELIGIBLE --> SERVER_ELIGIBLE: local setup or interrupted resume does not change server state
```

```mermaid
stateDiagram-v2
    [*] --> LOCAL_UNBOUND: fresh installation
    LOCAL_UNBOUND --> LOCAL_SAFETY_PENDING: server eligibility established / initialize or restore
    LOCAL_SAFETY_PENDING --> LOCAL_SAFE_FITNESS_PENDING: verify same UUID, key, encrypted store and safety record
    LOCAL_SAFETY_PENDING --> LOCAL_READY: verified same-UUID restore with complete fitness marker
    LOCAL_SAFE_FITNESS_PENDING --> LOCAL_READY: all fitness values and completion marker durably verified
    LOCAL_SAFE_FITNESS_PENDING --> LOCAL_SAFE_FITNESS_PENDING: interrupted return / Home with completion pill
    LOCAL_SAFE_FITNESS_PENDING --> LOCAL_LOCKED: logout / confirmed reauth required
    LOCAL_READY --> LOCAL_LOCKED: logout / confirmed reauth required
    LOCAL_LOCKED --> LOCAL_READY: same-UUID session and protected local gate pass
    LOCAL_LOCKED --> LOCAL_SAFE_FITNESS_PENDING: same-UUID session and safety pass / fitness still incomplete
    LOCAL_LOCKED --> ACCOUNT_MISMATCH: different UUID attempts login
    ACCOUNT_MISMATCH --> LOCAL_LOCKED: discard other session; retain ciphertext
```

Server transitions must be monotonic, keyed by UUID, idempotent under retries and written with server time; retries read the latest trusted server state. Device-local completion must be durable and protected under the same UUID, with idempotent retries that never duplicate local measurements. A failed or ambiguous **server eligibility or local safety** write leaves those gates closed. A failed fitness-field write retains only the last verified values and never marks fitness complete; an already safe returning account may keep unrelated Home access. If a cloud state read fails during first setup, fail closed. After prior server eligibility and local readiness, a temporary network failure alone cannot prove revocation or erase local eligibility.

**Owner-selected provisional-row cleanup target (design only):** For a new unverified email, the candidate deadline is 15 minutes after the **latest issued** 10-minute OTP expires if no successful verification or password enrollment occurred. For a verified OTP with no initial password enrollment, it is 15 minutes after verification. OTP expiry **does not delete** `auth.users`; a separately approved server-side cleanup mechanism is required. The app does not preserve a password-pending resume stage: a returning user enters Email and obtains a fresh OTP. If the same provisional UUID survives, a trusted server must re-verify and allow **initial** enrollment on that UUID without duplication; if safely deleted, a fresh signup gets a new UUID. Supabase may create `auth.users` at `signInWithOtp`, so “no completed Tio account” is a product/lifecycle distinction. Server-only cleanup must recheck the exact UUID and trusted enrollment/activation markers immediately before deletion, reject ambiguous or racing writes, and never target a password-complete, server-eligible or locally bound user. These windows are targets, not exact-deletion promises. The separate **proposed 30-day inactivity rule** applies only to password-complete accounts missing mandatory cloud-profile fields, with a 7-day warning, trusted server activity and race-safe preflight; it never applies merely because local fitness onboarding is incomplete. No cleanup mechanism is approved or running. See [ADR-019 cleanup proposal](25-MINIMAL-CLOUD-PROFILE-AND-LOCAL-ONBOARDING.md).

## Trust boundaries and direct password mutation blocker

```mermaid
flowchart LR
    UI[Expo UI / editable metadata] --> SDK[Supabase Auth SDK]
    SDK --> AUTH[Supabase Auth: OTP creates session]
    AUTH --> API[PostgREST / protected server operations]
    AUTH --> SERVER[Server-owned account eligibility]
    API --> RLS[RLS: auth.uid plus server-owned eligibility only]
    SERVER --> RLS
    AUTH --> DIRECT[Direct updateUser password endpoint]
    DIRECT --> RISK[Existing password can be replaced after OTP]
    SDK --> LOCAL[Protected same-UUID binding and encrypted local readiness]
    SERVER -. previously established same-UUID eligibility .-> HOME[Home requires both gates]
    LOCAL --> HOME
    RLS -. no authority over Auth endpoint .-> DIRECT
```

`verifyOtp` creates a real Auth session **before** password/profile completion. Treat it as identity proof, not full Tio activation. Every protected cloud table/function/storage policy must enforce both `auth.uid()` ownership and the relevant current server-owned eligibility; no broad `TO authenticated`-only read. A forged `local_complete` request, metadata value or client flag must change neither server eligibility nor cloud authorization. A stale JWT claim must not upgrade access: query trusted server state for sensitive operations or use a separately proven freshness mechanism; revocation cannot be claimed during offline use. Client gets only a publishable key, never a service-role/secret key. Local workout data remains encrypted on device and is never uploaded by this contract.

**Unresolved:** RLS cannot intercept Supabase Auth's direct `updateUser({ password })`. The local PoC proved a recently OTP-authenticated existing user could replace a password. Using password Sign In avoids an accidental app call but is **not server-side prevention**. A trusted server can distinguish *first enrollment* from *later change* using its own monotonic enrollment marker, but writing that marker after a client `updateUser` call is not atomic proof that a direct call was the first one. Do not claim an `auth.users` hash, user metadata, app route, or this proposed record blocks direct mutation.

Before production, the owner must choose and security-test one explicit policy: **(A)** accept that email ownership via OTP can change an existing password through Supabase Auth, while normal password Sign In never invokes that operation and Forgot/Reset Password is explicit; or **(B)** require Auth-level prevention of direct replacement, which needs a provider-supported policy/hook or controlled password-enrollment path proven to cover direct Auth calls. Current documented hooks do not establish such coverage. Requiring the current password might protect later changes but could obstruct first enrollment; compatibility is unverified. If (B) cannot be proven, keep Auth implementation blocked rather than imply the UI is a security control. [Supabase `updateUser`](https://supabase.com/docs/reference/javascript/auth-updateuser) · [password security](https://supabase.com/docs/guides/auth/password-security) · [Auth hooks](https://supabase.com/docs/guides/auth/auth-hooks).

## Errors, abuse, recovery and hosting

| Event | Safe behavior / evidence boundary |
|---|---|
| Invalid, expired or replayed OTP | Reject; retain locked stage; generic accessible error; never log code. Local rejection was proven. |
| Resend or HTTP 429 | Honor actual server retry timing; UI countdown is explanatory only. Local immediate resend failed and request after 61 seconds passed. |
| 5 sends/email/hour; 5 failures/challenge; 15-minute cooldown | **Targets, not proven controls.** Local valid OTP still worked after five wrong codes. Need approved server-enforced design and negative tests without a client-only counter. |
| Email already represented by an Auth row on Sign Up | Keep the public response generic and do not perform a public existence lookup or automatic mode switch. A trusted server/provider flow must distinguish the **same provisional UUID without initial password** from a **password-complete UUID** after fresh OTP verification: permit only secure first enrollment on the surviving provisional UUID; after safe deletion, allow fresh signup; for password-complete accounts, offer the separate explicit Sign In/Forgot Password path without enrollment or silent reset. Never leak which case applied through response, timing or errors. The safe mechanism remains unverified and blocks implementation. |
| Password recovery | Separate Email → recovery verification → New Password → Sign In flow, preserving existing preview text/behavior. A recovery-authenticated session may permit direct Auth password update; test provider reset/re-auth behavior and same-UUID isolation before enabling. |
| Interrupted signup / app restart | Before initial password enrollment, ignore any provisional local session for product navigation and require fresh Email + OTP; same surviving provisional UUID may finish initial enrollment, subject to secure server proof and cleanup race checks. After password enrollment, re-read trusted stage: missing mandatory cloud fields resume without Home; complete cloud profile plus missing fitness fields may enter Home on a later same-user session **only after** protected local safety verification, with missing-value actions gated and Profile-screen completion pill. A valid persisted eligible session skips Sign In. |
| Email/provider error | Generic, non-enumerating and actionable retry where safe; do not claim an email was sent or unlock on timeout. |

No custom domain, Brevo SMTP, Google OAuth, paid Supabase upgrade or provider-setting change is approved. Supabase's built-in email provider is currently restricted to authorized project-team addresses and 2 messages/project/hour; it cannot establish public signup or the 5/email/hour target. Mailpit evidence cannot prove hosted Free-tier template/delivery behavior. Hosted template, delivery, quotas, rate enforcement and native Android/iOS persistence remain **BLOCKED/UNVERIFIED**. [Default SMTP](https://supabase.com/docs/guides/auth/auth-smtp) · [rate limits](https://supabase.com/docs/guides/auth/rate-limits) · [passwordless flow](https://supabase.com/docs/guides/auth/auth-email-passwordless).

## Next bounded implementation gate

After an explicit owner choice on direct password mutation and separate approval of private profile/schema, hosted email transport, rate enforcement and secure device session storage, start with a **small server-owned lifecycle and authorization slice**: one trusted stage transition, one own-row RLS policy, and negative tests for OTP-only, forged metadata, stale token, wrong UUID and retry. No workout upload, avatar, device snapshot, billing, cleanup job or production migration is authorized by this design PR. Keep status `BLOCKED` until the chosen password policy and hosted delivery can be demonstrated.


**Owner-approved provider compatibility refinement (2026-12-31):** Signup password enrollment and password reset require **8–64 Unicode code points and at most 72 UTF-8 bytes**. Both limits apply independently. Preserve exact input: no trimming, normalization, truncation or added complexity rules. Reject ill-formed Unicode rather than silently encoding replacement characters. Show clear validation feedback before dispatch; local validation errors preserve the purpose-bound grant for correction without renewing its server expiry. Trusted server validation must precede grant consumption and Admin mutation. Existing-account password sign-in has no new enrollment/reset restriction. The pinned provider checks its maximum using Go `len(password)` (bytes) and minimum using Unicode rune count: [provider source](https://github.com/supabase/auth/blob/0725a1d90cd9fbbb2a26f3baf18afd400a436f66/internal/api/password.go). This is an approved policy refinement and development-only implementation scope, not hosted evidence or release authorization.
