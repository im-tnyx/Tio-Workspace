# B2 offline Brevo delivery preparation

| Field | Scope |
|---|---|
| Implementation owner / previous agent / last commit agent | Codex root / no transfer / Codex root on the preceding B2 slice |
| Verified base | [PR #82](https://github.com/im-tnyx/Tio-Workspace/pull/82) squash `3764218ee181a07cda1ac164fd2c32b9d942fe0f` |
| Branch | `tnyx/06i-b2-brevo-local-preparation` |
| Owner decision, 2027-01-01 | Local preparation only while the managed Auth capability request is pending. The acknowledgement is in private custody. It establishes no provider guarantees. |
| Tracking | PROJECT_SYNC_PENDING. No published issue or PR for this local slice. Reconcile [Project #6](https://github.com/users/im-tnyx/projects/6) if publication is authorized. Refs [#63](https://github.com/im-tnyx/Tio-Workspace/issues/63), OPEN/BLOCKED. |

## What changes

Model one [Brevo v3 transactional message](https://developers.brevo.com/reference/send-transac-email) in memory from the exact synthetic message produced by the [accepted hook](../../../experiments/task06i/b2-offline/local-supabase/supabase/functions/_shared/native-delivery.mjs). The test intercepts the hook's existing Mailpit call only after the ledger grants dispatch. This avoids introducing a second sender, credential or counter. Mailpit remains the only runtime sink. No runtime imports this model.

- Allow one normalized recipient and one fixed sender on `example.invalid`. Preserve the fixed subject and the original six ASCII digits, including leading zeros, in plain text. Reject unexpected fields. Never log the message or include it in evidence.
- Model only the [single-recipient success example](https://developers.brevo.com/docs/send-a-transactional-email). A simulated 201 with one valid message ID means accepted for processing. It proves neither inbox arrival nor verification. Discard the ID and all provider error details.
- Keep refusals, ambiguous receipts and timeouts pending. Never resend, refund, or switch transports on uncertainty. Only the existing ledger can settle a reservation. A lost settlement response allows a state read. No cross-system atomicity is implied.

## Verification and limits

Run `node --test experiments/task06i/b2-offline/brevo-delivery.local.test.mjs` locally. All fixtures are synthetic. Test discovery for a published change requires a separate review of CI scope. Rollback removes the offline model, its tests and this pointer update. No runtime state requires cleanup.

[Native Auth](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md) owns challenges, credentials and sessions. Preserve the [broker](b2-native-otp-abuse-enforcement.md), [delivery ledger](b2-native-otp-delivery.md) and separate Tio admission. The [six targets](../../../docs/23-INPUT-LIMITS-OTP-AND-FUTURE-MEMBERSHIP.md) remain unchanged. Full native and combined enforcement remains UNVERIFIED for all six, including five failures per challenge and the 15-minute cooldown.

Before any real transport, separately approve sender and domain, server-only credentials, sensitive content retention and tracking, error handling and reconciliation. No Brevo or hosted Auth configuration, real mail, app change, Expo publishing or production deployment. Home LOCKED. P1 OPEN. B1 historical 5/18 and LIVE FROZEN. Production Auth STRICT NO-GO. Retain iOS SQLCipher and Keychain, reinstall and restore safety, physical transfer and recovery, hardware assurance and full cross-platform blockers.
