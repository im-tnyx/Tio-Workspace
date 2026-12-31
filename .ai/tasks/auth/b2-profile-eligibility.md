# Local B2 profile eligibility

Status: implementation in progress; provider and PostgreSQL integration not yet verified. Implementation owner: Codex root. Previous agent: none. Last commit agent/SHA: none for this slice; baseline `636b8b92559114c043ec05f1867c501e1fec1369`.

The owner authorized the local-only profile eligibility slice under the [native Auth contract](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md). Worktree: `tnyx/06i-b2-profile-eligibility-isolated`. PR #74 credential lifecycle is retained. Protected Data API/Storage/Edge acceptance, encrypted-store readiness, production schema, hosted operations and account deletion are outside this slice.

The disposable fixture adds private profile and operation records. Broker requests derive UUID and session from live provider validation and private admission. The server stores profile setup progress, returns the first missing field, and atomically marks complete profiles eligible. The operation identifier supports readback of an uncertain write. The local sex options and mobile representation are fixture choices, not final production policy. Server eligibility is not device-store readiness; Home remains locked by the existing development flow.

Deterministic tests cover adapter validation and existing broker behavior. The SQL fixture and local provider integration need execution on the pinned disposable stack; mocked tests do not establish database privileges, transaction behavior or provider revocation. Actual provider evidence and independent security review remain required. Native OTP abuse gaps remain release blockers, P1 OPEN, Issue #63 OPEN/BLOCKED and production Auth STRICT NO-GO.

Rollback: withdraw the branch and dispose of the exclusive disposable stack. No production migration or deployment is authorized.
