# B2 native OTP delivery enforcement

Codex root owns implementation and is the last commit agent. No transfer. Branch `tnyx/06i-b2-native-otp-delivery` starts from [PR #81](https://github.com/im-tnyx/Tio-Workspace/pull/81) squash `abbef5273afbd68c13d4574e49d00e7e44ce1629`. Owner scope is an isolated local experiment, independent review, sanitized evidence and a draft PR. Preserve [all six targets](../../../docs/23-INPUT-LIMITS-OTP-AND-FUTURE-MEMBERSHIP.md) and [the Native Auth contract](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md).

## Decision and trust boundaries

Use the supported [Send Email Hook](https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook) on local Auth v2.199.0 with synthetic Mailpit only. Auth keeps all identities, codes, credentials, challenges and sessions. Neither a delivered code nor a provider session creates Tio admission. Preserve existing gateway denials and the [broker's preflight and verification controls](b2-native-otp-abuse-enforcement.md). Only the hook charges the global **delivery** ledger. The broker has its own conservative **request** budget. Never add their counts. A rejected or uncertain request may consume broker capacity.

The [pinned HTTP caller](https://github.com/supabase/auth/blob/v2.199.0/internal/hooks/hookshttp/hookshttp.go) signs a new header ID per attempt while reusing the serialized [event](https://github.com/supabase/auth/blob/v2.199.0/internal/hooks/v0hooks/v0hooks.go). Verify the exact body, fresh timestamp and v1 signature before processing. Key the operation by signed `metadata.uuid`, bind the bytes with a separate keyed tag and serialize a trimmed lowercased synthetic recipient across signup, recovery and magic link. A new provider event is a new request. Reject other actions in this opt-in sandbox. An eventual production design must explicitly support unrelated security notifications.

One transaction reserves a slot before dispatch. Only the first successful reservation may send. An acknowledgement settles that slot at the later timestamp. Duplicates read the existing state. Denials never charge and cannot become sends on retry. A missing result stays pending, blocking further delivery even beyond the window. A lost finish response triggers one readback. Never resend automatically, reset the tagging key or clear pending state to restore availability. For this disposable fixture, reconcile privately and dispose of the isolated run. No ongoing retention or key rotation policy is approved. Auth, the ledger and Mailpit have separate commits.

## Acceptance boundaries

Use the [owner procedure](../../../experiments/task06i/b2-offline/local-compose/OWNER-RUN.md#native-otp-delivery) and record observed outcomes by exact head on the draft. PASS below carries forward the accepted local broker scope only. Scope any further PASS to observed delivery paths. A row count in Auth cannot prove challenge identity, invalidation or verification.

| Target | Broker | Native provider requirement | Combined requirement |
|---|---|---|---|
| Six ASCII digits | PASS | Confirm signed envelope and delivered format separately from validation | All native purpose and format checks |
| 600 seconds and single use | PASS | Keep expiry and consumption proof separate from delivery | Direct and broker single-use guarantees |
| 60 seconds | PASS | One recipient interval across confirmation, resend and recovery | Same delivery gate across sources |
| Five per rolling hour | PASS | Charge once per dispatch, including concurrent and retried events | Shared window across purposes, separate broker preflight |
| Five failures per challenge | PASS | UNVERIFIED, first-factor provider decision required | UNVERIFIED |
| 15-minute cooldown | PASS | UNVERIFIED, durable provider denial across purposes required | UNVERIFIED |

The [available hooks](https://supabase.com/docs/guides/auth/auth-hooks) and [project or IP quotas](https://supabase.com/docs/guides/auth/rate-limits) establish no such first-factor failure or cooldown guarantee. Preserve all unresolved requirements. No real mail, hosted operations, Expo publishing or production rollout. Home LOCKED. P1 OPEN. B1 historical 5/18 and LIVE FROZEN. Issue #63 OPEN/BLOCKED. Production Auth STRICT NO-GO. Retain iOS SQLCipher and Keychain, reinstall and restore safety, physical transfer and recovery, hardware assurance and full cross-platform blockers.
