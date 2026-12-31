# Managed Supabase native Auth contract amendment

Implementation owner and last change author is Codex root. Baseline is main 936bb9ecebbfb8ce813bcf0229ec32ecbe8e4f6b. Owner accepted the six native Auth contract amendments and authorized local-only implementation after contract merge. OTP abuse targets are retained without relaxation.

See the [owner-approved contract](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md). Native authentication and server-owned Tio resource authorization are separate authorities. The accepted direction replaces universal atomic Tio credential-grant enforcement and records approved boundaries for sessions and provider-wide password policy. Native-route abuse enforcement remains an open release gate.

PR #72 merged as fb1ba13137305a93f3d8b01e7271480910ccd0c2 after formal im-tio approval of 6f3a82439be2e54b666ca83bdb64f2588e3efd64. Main preserves the reviewed rejection evidence and the local diagnostic receipt. The diagnostic was not repeated.

P1 OPEN, Issue #63 OPEN/BLOCKED, B1 BLOCKED/FROZEN, hosted evidence 5/18, production Auth STRICT NO-GO. No runtime implementation or hosted change is included.

Independent architecture/security review of the proposal found no additional blocking design issue after clarifying verified-email admission and direct-native-bearer behavior. The broker explicitly rejects anonymous/unconfirmed users and grants no admission from a bearer alone. The review also prompted memory-only workflow handles and protected temporary server token storage. This is a proposed-contract review, not runtime acceptance. Relative links and diff checks passed. Runtime tests were not repeated.

The contract branch was reconciled with main after PR #72 merged. Formal im-tio approval and passing checks on the reconciled contract HEAD precede the authorized squash merge. Local implementation begins after that merge.

Independent review of the owner-decision update passed after clarifying that password update, not OTP verification, revokes other provider sessions and that local fixtures gate acceptance rather than renewed implementation permission. All six amendments and retained abuse targets are recorded.
