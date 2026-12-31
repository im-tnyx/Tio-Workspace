# Local B2 profile eligibility

Status: draft implementation; provider and PostgreSQL integration not yet verified. Implementation owner: Codex root. Previous agent: none. Previous implementation commit agent/SHA: Codex root / `b8e1f01084720abdfd1f98eeb561ddced60495ba`; main baseline `26a7ae54c57047ec8fd4ca474f2ac8cb276fe600`.

The owner authorized the local-only profile eligibility slice under the [native Auth contract](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md). Worktree: `tnyx/06i-b2-profile-eligibility-isolated`. PR #74 credential lifecycle is retained. Protected Data API/Storage/Edge acceptance, encrypted-store readiness, production schema, hosted operations and account deletion are outside this slice.

The disposable fixture adds private profile and operation records. Broker requests derive UUID and session from live provider validation and private admission. The server stores profile setup progress, returns the first missing field, and atomically marks complete profiles eligible. The operation identifier supports readback of an uncertain write. The local sex options and mobile representation are fixture choices, not final production policy. Server eligibility is not device-store readiness; Home remains locked by the existing development flow.

Deterministic tests cover adapter validation and existing broker behavior. The SQL fixture and local provider integration need execution on the pinned disposable stack; mocked tests do not establish database privileges, transaction behavior or provider revocation. Actual provider evidence and independent security review remain required. Native OTP abuse gaps remain release blockers, P1 OPEN, Issue #63 OPEN/BLOCKED and production Auth STRICT NO-GO.

[Draft PR #77](https://github.com/im-tnyx/Tio-Workspace/pull/77) was published with independent review requested. The affected suite passed 34 deterministic tests; six provider integration tests were skipped. The supported Windows Docker CLI was later found through `Get-Command`, with desktop-linux server and Compose responding. The pinned-stack preservation and private evidence directory returned OS permission denied; owner-run access is needed to identify the approved stack and preserve runtime evidence. No runtime receipt was created. Project #6's PR #77 tracking item was read back as Blocked. The remaining Project field classifications require reconciliation; `PROJECT_SYNC_PENDING` until those are verified.

Rollback: withdraw the branch and dispose of the exclusive disposable stack. No production migration or deployment is authorized.
