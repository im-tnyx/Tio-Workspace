# Managed Supabase native Auth contract amendment

Implementation owner and last change author is Codex root. Baseline is main 936bb9ecebbfb8ce813bcf0229ec32ecbe8e4f6b. Owner accepted the six native Auth contract amendments and authorized local-only implementation after contract merge. OTP abuse targets are retained without relaxation.

See the [owner-approved contract](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md). Native authentication and server-owned Tio resource authorization are separate authorities. The accepted direction replaces universal atomic Tio credential-grant enforcement and records approved boundaries for sessions and provider-wide password policy. Native-route abuse enforcement remains an open release gate.

PR #72 remains a separate rejection closeout at 6f3a82439be2e54b666ca83bdb64f2588e3efd64. All applicable checks and App 5032971 guard passed. Marked ready and formal im-tio review requested. At last readback review was pending, so merge was not performed. Diagnostic evidence is preserved and was not repeated.

P1 OPEN, Issue #63 OPEN/BLOCKED, B1 BLOCKED/FROZEN, hosted evidence 5/18, production Auth STRICT NO-GO. No runtime implementation or hosted change is included.

Independent architecture/security review of the proposal found no additional blocking design issue after clarifying verified-email admission and direct-native-bearer behavior. The broker explicitly rejects anonymous/unconfirmed users and grants no admission from a bearer alone. The review also prompted memory-only workflow handles and protected temporary server token storage. This is a proposed-contract review, not runtime acceptance. Relative links and diff checks passed. Runtime tests were not repeated.

Owner decision recorded. PR #72 still lacks formal im-tio approval at the latest live readback. Reconcile this branch with main after #72 merges, obtain final-HEAD formal review and passing checks, then squash merge #73 under the owner authorization. Implementation starts only after that merge. No additional owner merge confirmation is required.

Independent review of the owner-decision update passed after clarifying that password update, not OTP verification, revokes other provider sessions and that local fixtures gate acceptance rather than renewed implementation permission. All six amendments and retained abuse targets are recorded.
