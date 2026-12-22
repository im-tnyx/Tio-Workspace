# Task 06I-B2 — local Auth development review

| Field | Value |
|---|---|
| Status | **REVIEW** for local development. B1 BLOCKED/FROZEN. Release approval pending. |
| Scope | Offline PostgreSQL/Auth prototype and Android development-build integration with synthetic fixtures. |
| Implementation owner | Codex root |
| Previous agent | None for this implementation slice |
| Last commit agent | Codex root. Preserved source checkpoint `60a4d61dbed3d8db63381d5324082335f3750b35`; published B2 review source commit `756871dbe0da8793e0efdde9ba950e22db7f7903`. Verify the latest task receipt from the Git branch tip. |
| Branch | tnyx/06i-b2-review, Draft PR #68; source commit `756871dbe0da8793e0efdde9ba950e22db7f7903` was pushed and read back before the Expo integration update. |
| Approval | Owner-approved offline sequencing exception, local provider validation and development UI. Owner accepted the Android OTP screen UX and authorized the clean review branch commit and push on 2026-12-17. Draft PR #68 is open; merge, hosted work and release remain separately gated. |
| Tracking | Task 06I-B2 local tracking item in [Project #6](https://github.com/users/im-tnyx/projects/6). `PROJECT_SYNC_PENDING`: PR #68 item was read back as Backlog after a field-write scope denial. [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63) remains OPEN / Blocked. |

## Scope and boundaries

The owner authorized independent progress on local B2 while B1 remains blocked. PostgreSQL schema and fixtures stay under experiments. The provider uses purpose-bound OTP grants, server-owned password operations, rate limits, an operation ledger and quarantine for indeterminate outcomes. The local stack uses synthetic identities and fake mail. Runtime checks bind the local provider and the approved disposable database identity. See the [portable review guide](../../../experiments/task06i/b2-offline/local-compose/OWNER-RUN.md).

Android development mode requires explicit local configuration and the development guard. The existing signup, sign-in and recovery UI uses the provider through the injected Auth service. Verification yields a purpose-bound grant. Explicit password sign-in establishes the local session. Recovery requires a separate grant and returns to sign-in. The development client uses SDK session storage and a retained-account binding. Passwords and OTP grants stay out of persisted UI state. Protected Home and local workout data remain gated.

## Evidence retained

| Scope | Observed result |
|---|---|
| Offline PostgreSQL checkpoint | **13/13 PASS**, including concurrent consumption, rollback, RLS/grants and local timing criteria. This result belongs to the earlier offline source checkpoint. |
| Local Supabase provider checkpoint | **4/4 PASS** for signup/enrollment, sign-in, recovery/reset, bypass rejection and ambiguous Admin-operation quarantine. Readback confirmed loopback-only publication and private-table RLS/grants. |
| Earlier Android development checkpoint | Signup, sign-in, recovery, cold SDK restore/logout, mismatched-account rejection and original-account re-login verified. Affected rejection cleanup was retested with a database readback. |
| Android OTP follow-up | Actual signup and recovery Resend taps showed generic feedback. Early requests kept one challenge. After cooldown the newer challenge superseded the earlier one and verified. On Back and re-request, the OTP input was empty and Continue disabled. |
| Source checks | Repository 33/33 and local gateway/provider unit tests 21/21 at the tested source. Independent source/security delta reviews passed for the reviewed changes. |
| Owner UX | Android OTP screen accepted. The floating development Tools badge was moved clear of the Resend action. |

The original local preservation branch retains the detailed run procedure, earlier failures, source-bound device receipts and private evidence. This review branch carries final runtime source and the sanitized summaries. Historical synthetic failure state remains retained. The local fixed-code fixture demonstrates challenge supersession and purpose separation. Hosted email delivery and immediate access-token invalidation are separate verification items. The owner authorized the clean review branch commit and push; remote source commit readback matched `756871dbe0da8793e0efdde9ba950e22db7f7903`. Draft PR #68 is open; it has not merged.

The PR #68 Expo integration combines the merged PR #67 environment-driven Expo owner, slug, project ID and main-card runtime with the development-only B2 native identifier and disabled local OTA updates. It rejects simultaneous local Auth and Expo Go card modes. The EAS preview profile retains its required `preview` environment, while the local development profile remains separate; local configuration now requires the three non-secret Expo identity variables. The merged Expo SDK dependency versions and compatible `expo-dev-client` patch are in the lockfile. Repository verify 33/33, local B2 tests 21/21, targeted Expo config/card tests 15/15, EAS profile test 1/1 and offline `expo:check` passed after integration. The full Expo policy suite had two Windows executor failures (shell lookup and symlink creation); these are not reported as source PASS. The exact-head CI and independent review results for later commits are recorded below.

PR #68 CI exposed a pinned Linux fixture assumption: the first integration tip was a two-parent merge commit, while the protected Task 06I-B1 native admission fixture compares its observed parent string with one exact parent SHA. The fixture returned `TEMP_AUTH_ADMISSION_BLOCKED` in that shape. No B1 source, trust rule or historical evidence was changed. At the subsequent single-parent tip `780aba0efbe96a843f26b01ad3ede56598305a95`, the pinned Linux, security contract, PostgreSQL parity, attribution and repository checks completed successfully. A later source commit needs its own CI readback.

An independent read-only PR #68 review at `780aba0efbe96a843f26b01ad3ede56598305a95` found that Admin password operations checked the OTP email only after mutation. The local provider delta now carries the operation email into enrollment/recovery, rejects a mismatched provider email before `PUT`, and validates the update response. Fake-backed operations use the same email binding. Targeted local Auth/provider tests **23/23 PASS** and repository `npm run verify` **33/33 PASS** on the working delta. Independent delta re-review found the already-present drift case mitigated; a provider email change between Admin `GET` and `PUT` remains a race that post-response quarantine cannot undo. This is not an atomic hosted-provider guarantee. The prior PostgreSQL and local Supabase runtime checkpoints were not rerun for this delta, and current-PR CI must be checked on its eventual commit.

Project #6 reconciliation attempted at 2026-12-22T06:36Z after the provider fix: existing PR #68 item and current field options were discovered, but the first Status write was denied because the CLI token lacks `project` scope. Readback still showed Backlog. No Project value was changed and no credential or scope change was attempted. `PROJECT_SYNC_PENDING`; an owner-controlled Project-capable session must rediscover the item, sync its local review fields and verify readback.

## Remaining gates

The [two delivery stages](../../../docs/27-OTP-FIRST-AUTH-LIFECYCLE.md#owner-approved-delivery-stages--2026-12-14) keep local development separate from release. B1, hosted provider verification and email, production protected binding/encrypted storage, physical-device/iOS QA, dependency disposition and formal PR review remain separate. The clean branch received an independent staged-diff review. Draft PR #68 is open; owner authorization is still required for merge, hosted changes, deployment and release. Use a non-closing reference to Issue #63.
