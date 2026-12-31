# Task 06I-B2 — password policy alignment and regression hardening

| Field | Value |
|---|---|
| Status | In Progress — draft delivery and exact-head CI pending |
| Implementation owner | Codex root |
| Previous agent | None for this slice |
| Last commit agent | Codex root; base `d2ef46a3c88502e64aae84f54886ed10c12249dc`; final SHA belongs in draft PR receipt |
| Branch | `tnyx/06i-b2-auth-policy-hardening` |
| Approval | Owner's explicit 2026-12-31 bounded implementation/push/draft-PR authorization and subsequent Unicode/provider compatibility decision |
| Tracking | Refs [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63); remains OPEN/Blocked |
| Project | `PROJECT_SYNC_PENDING`: 2026-12-31 CLI read denied, missing `read:project` scope; no duplicate item created and no credential/scope changes. Pending discovery/readback and applicable Status/Evidence reconciliation on Project #6. |

## Approved scope and design

Align development-only enrollment/reset UI, application service, trusted gateway and local provider to ADR-017: 8–64 Unicode code points, maximum 72 UTF-8 bytes. Preserve exact input. Reject ill-formed Unicode rather than silently replacing it during encoding. Existing-account sign-in remains unrestricted by this new-password policy.

Client/server validators use the same explicit code-point and UTF-8 semantics without a native TextEncoder dependency. Server validation precedes provisioning/grant claim/Admin mutation. The application controller validates before discarding its grant; recoverable input errors allow correction without a new request or renewed expiry. Dispatch still discards the grant before awaiting an uncertain mutation. UI validation uses the existing alert mechanism and preserves layout/navigation/keyboard structure.

Extend the existing security workflow with explicitly named deterministic B2 suites, expected discovery/pass counts and zero fail/cancelled/skipped/todo assertions. Preserve B1 top-level suites, pinned Linux jobs, permissions and check names. Runtime PostgreSQL/Supabase tests are excluded from deterministic source evidence and require their own existing opt-in environment. No new framework or infrastructure.

Reconcile material status only: live GitHub confirmed PR #62 merged at `bfff671d0b36a445bdee592a6e5b2124fd675779`, #68 at `d675eea94103f8bc7223f0e3c349c779ee9138c3`, #69 at the task base. Keep historical receipts explicitly historical. Source: connected GitHub metadata read 2026-12-31.

## Validation and independent review

- App/shell tests: 36/36 PASS; focused development Auth tests 14/14.
- Deterministic B2 gateway/provider: 24/24 PASS, zero skipped/cancelled/todo. This is the workflow's explicit expected discovery count, not yet an observed GitHub CI count.
- Boundaries: 0/7/8/9/63/64/65 ASCII lengths; 7/8 emoji; 63 code points with 65 UTF-16 units; 71/72/73 UTF-8 bytes; composed/decomposed Unicode; whitespace exact preservation; ill-formed Unicode rejection. Enrollment/reset correction, grant replay prevention, cleared grant, uncertain dispatch, and unrestricted sign-in covered.
- TypeScript, ESLint and token checker/self-test PASS. Expo config/card suites 15/15 PASS with workspace temp directory. `git diff --check` PASS.
- Independent read-only reviewer `/root/independent_review` initially requested changes for local provider minimum 12; fixed TOML/Compose configuration and added deterministic assertions. Reviewer reran client 14/14 and B2 24/24, found no further blocking code/workflow finding. Final documentation/commit review pending. This is not formal GitHub APPROVED.
- Full existing B1 source suite and attribution fixture results are recorded in the draft PR once settled; do not infer them from the focused tests.
- Actual PostgreSQL, local Supabase runtime, native device, hosted provider and real email were not run for this slice. No hosted credentials or runtime provisioning were used.

## Remaining gates and next action

Publish only this feature branch and create a draft PR; obtain exact-head CI/readback and independent review evidence. Workflow and AGENTS changes are protected: the owner/admin must separately provide the established exact-PR-and-HEAD integrity approval before the required attribution guard can pass. Never set it as an agent or weaken protection. No ready transition or merge is authorized.

The Admin GET–PUT identity race stays an open P1 release blocker. B1 remains BLOCKED/FROZEN; canonical accepted hosted evidence stays 5/18. Hosted/production Auth, mail, schema deployment, new installer/preparer work and release activation remain unauthorized. Rollback is to withdraw this draft or revert its bounded changes through review; no provider state has changed.
