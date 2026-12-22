# Task 06I-B2 — local Auth development review

| Field | Value |
|---|---|
| Status | **VERIFICATION** for merged development-only local B2. B1 BLOCKED/FROZEN; hosted and release Auth remain blocked. |
| Scope | Offline PostgreSQL/Auth prototype and Android development-build integration with synthetic fixtures. |
| Implementation owner | Codex root |
| Previous agent | None for this implementation slice |
| Last commit agent | Codex root. Preserved source checkpoint `60a4d61dbed3d8db63381d5324082335f3750b35`; published B2 review source commit `756871dbe0da8793e0efdde9ba950e22db7f7903`. Verify the latest task receipt from the Git branch tip. |
| Branch | `main` at squash `d675eea94103f8bc7223f0e3c349c779ee9138c3`; review HEAD `b080f3ef50eb8592d38300fe4e69d7e412ec75ed` and the separate offline evidence branch/worktree are preserved. |
| Approval | Owner approved squash merge of exact review HEAD after formal `im-tio` approval, required checks, `CLEAN` merge state, resolved threads and Project readback. GitHub merged [PR #68](https://github.com/im-tnyx/Tio-Workspace/pull/68) on 2026-12-22. Hosted work, B1 and release remain separately gated. |
| Tracking | [Project #6](https://github.com/users/im-tnyx/projects/6) PR #68 item had `In Review` / `Local` / `Offline Verified` before merge. Post-merge `Verification` readback is pending; see `PROJECT_SYNC_PENDING` below. [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63) remains OPEN / Blocked. |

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

The original local preservation branch retains the detailed run procedure, earlier failures, source-bound device receipts and private evidence. The review branch carries final runtime source and sanitized summaries. Historical synthetic failure state remains retained. The local fixed-code fixture demonstrates challenge supersession and purpose separation. Hosted email delivery and immediate access-token invalidation are separate verification items. PR #68 merged only the development-only local slice; both source branches and their worktrees remain preserved pending a separate cleanup audit.

The PR #68 Expo integration combines the merged PR #67 environment-driven Expo owner, slug, project ID and main-card runtime with the development-only B2 native identifier and disabled local OTA updates. It rejects simultaneous local Auth and Expo Go card modes. The EAS preview profile retains its required `preview` environment, while the local development profile remains separate; local configuration now requires the three non-secret Expo identity variables. The merged Expo SDK dependency versions and compatible `expo-dev-client` patch are in the lockfile. Repository verify 33/33, local B2 tests 21/21, targeted Expo config/card tests 15/15, EAS profile test 1/1 and offline `expo:check` passed after integration. The full Expo policy suite had two Windows executor failures (shell lookup and symlink creation); these are not reported as source PASS. The exact-head CI and independent review results for later commits are recorded below.

PR #68 CI exposed a pinned Linux fixture assumption: the first integration tip was a two-parent merge commit, while the protected Task 06I-B1 native admission fixture compares its observed parent string with one exact parent SHA. The fixture returned `TEMP_AUTH_ADMISSION_BLOCKED` in that shape. No B1 source, trust rule or historical evidence was changed. At the subsequent single-parent tip `780aba0efbe96a843f26b01ad3ede56598305a95`, the pinned Linux, security contract, PostgreSQL parity, attribution and repository checks completed successfully. The later exact review HEAD and merged tree have their own CI readback below.

An independent read-only PR #68 review at `780aba0efbe96a843f26b01ad3ede56598305a95` found that Admin password operations checked the OTP email only after mutation. The local provider delta now carries the operation email into enrollment/recovery, rejects a mismatched provider email before `PUT`, and validates the update response. Fake-backed operations use the same email binding. Targeted local Auth/provider tests **23/23 PASS** and repository `npm run verify` **33/33 PASS** on the working delta. Independent delta re-review found the already-present drift case mitigated; a provider email change between Admin `GET` and `PUT` remains a race that post-response quarantine cannot undo. This is not an atomic hosted-provider guarantee. The later exact-head PostgreSQL and local Supabase runtime results are reported in the PR #68 merge receipt below.

The initial Project #6 reconciliation attempt at 2026-12-22T06:36Z was denied because the CLI token lacked `project` scope; readback then showed Backlog. A later authorized owner browser session set the existing PR #68 item to `In Review` / `Local` / `Offline Verified` and verified those values after reload. No credential or scope was changed.

## Remaining gates

The [two delivery stages](../../../docs/27-OTP-FIRST-AUTH-LIFECYCLE.md#owner-approved-delivery-stages--2026-12-14) keep local development separate from release. B1, hosted provider verification and email, production protected binding/encrypted storage, physical-device/iOS QA and dependency disposition remain separate. Formal `im-tio` approval covered review HEAD `b080f3ef50eb8592d38300fe4e69d7e412ec75ed`; the owner separately authorized squash merge. The Admin GET–PUT email race blocks hosted/release wrong-identity acceptance until an atomic provider binding or equivalent control is proved. Use a non-closing reference to Issue #63.

## PR #68 post-merge verification — 2026-12-22

- GitHub merged review HEAD `b080f3ef50eb8592d38300fe4e69d7e412ec75ed` into `main` as squash `d675eea94103f8bc7223f0e3c349c779ee9138c3`. The merge commit's tree equals the reviewed HEAD tree `ae510bcd009f5aafdd4039fb56ea14ff52d712f9`. The primary checkout fast-forwarded to that exact commit and was clean.
- Formal `im-tio` review was `APPROVED` on the exact review HEAD. The App-owned attribution check and other applicable PR checks passed, merge state was `CLEAN`, and no review threads remained. Main Protection was not bypassed.
- On merged `main`, fresh `npm ci --no-audit --no-fund` followed by `npm run verify` passed, including 33/33 tests. Earlier local PostgreSQL 14/14 and actual disposable Supabase 4/4 belong to the identical reviewed source tree; they were not rerun after squash.
- [Main shell checks](https://github.com/im-tnyx/Tio-Workspace/actions/runs/51106101691) passed. Its `Publish main Expo Go Projects card` job, including `Publish and verify both Expo Go launch targets`, passed. [Post-merge attribution audit](https://github.com/im-tnyx/Tio-Workspace/actions/runs/51106101609), [PostgreSQL parity](https://github.com/im-tnyx/Tio-Workspace/actions/runs/51106101660), [attribution fixture tests](https://github.com/im-tnyx/Tio-Workspace/actions/runs/51106101670), [security experiment checks](https://github.com/im-tnyx/Tio-Workspace/actions/runs/51106101663) and [CodeQL push analysis](https://github.com/im-tnyx/Tio-Workspace/actions/runs/51106098250) all completed successfully on the squash commit.
- `PROJECT_SYNC_PENDING`: The pre-merge PR #68 and local B2 task items were `In Review` / `Local` / `Offline Verified`. Post-merge Status should be `Verification` for both, retaining the other two fields. The CLI Project write credential is unavailable and the signed-in UI operation was blocked by automatic stale-window review after user input. Owner-side field update and independent live readback remain pending; neither item is Done or archived.
- Local B2 is a development-only implementation. No hosted Supabase request, real mail, Expo Auth release activation or production deployment followed this merge. B1 remains BLOCKED/FROZEN, Issue #63 remains OPEN, and production Real Auth remains STRICT NO-GO.
