# B2 native OTP abuse enforcement

Implementation owner and last commit agent are Codex root. Previous agent none. Branch `tnyx/06i-b2-native-otp-abuse-enforcement` starts from verified [PR #80](https://github.com/im-tnyx/Tio-Workspace/pull/80) squash `26ba0355a67381dd45d5c39761a0dde36f215dbc`. Owner scope covers local synthetic defense, evidence and a draft only. Preserve [ADR-017 targets](../../../docs/23-INPUT-LIMITS-OTP-AND-FUTURE-MEMBERSHIP.md) and all [Native Auth amendments](../../../docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md).

## Enforcement boundaries

One private row serializes both workflows for a trimmed, lowercased email. A reservation charges the rolling hour before any send. The provider outcome updates that same slot so a slow dispatch cannot shorten the next interval. A refusal can conservatively consume capacity. A lost delivery or verification outcome stays fenced for separate reconciliation. No blind retry. An explicit provider rejection can represent an invalid or expired code. An unavailable or unrecognized outcome cannot be treated as another chance.

The broker reads trusted database time after lock acquisition. Verification reserves an attempt before calling Auth. A late provider success cannot extend the original ten minutes or create a usable grant. The fifth confirmed failure closes that challenge. Cooldown stays on the email row across purpose changes. A fresh challenge after cooldown still needs a send slot. OTP alone creates no Tio admission. Scoped password sign-in and every later live authorization check remain mandatory.

| Target | Broker authority | Separate provider evidence required |
|---|---|---|
| Six digits | Exact ASCII string and fixed purpose | Mailpit format and matching signup and recovery verification |
| 600 seconds | Reservation deadline, save and single claim | Live in-window and expired controls, consumption of the native challenge |
| 60 seconds | Shared send slot for both purposes | Common interval across confirmation, resend and recovery |
| Five per rolling hour | Five reserved slots per normalized email | Shared native email budget across relevant delivery paths |
| Five failed verifications | One serialized in-flight attempt per challenge | Native per-challenge denial at the limit |
| 15 minutes | Server-owned email cooldown | Durable native cooldown across purposes and bounded recovery |

In pinned Auth v2.199.0 [configuration](https://github.com/supabase/auth/blob/v2.199.0/internal/conf/configuration.go), keep the configured six digits, 600 seconds and 60-second SMTP frequency. [Mail delivery](https://github.com/supabase/auth/blob/v2.199.0/internal/api/mail.go) uses separate confirmation and recovery timestamps. [Verification](https://github.com/supabase/auth/blob/v2.199.0/internal/api/verify.go) checks purpose-specific expiry. [Confirmation and recovery](https://github.com/supabase/auth/blob/v2.199.0/internal/models/user.go) clear one-time state. [Project quotas and IP throttling](https://supabase.com/docs/guides/auth/rate-limits) do not establish the required challenge and email policies. Leave the gateway deny rules in place. They prove no independent provider limit.

## Acceptance record

Use the [six-service guide](../../../experiments/task06i/b2-offline/local-compose/OWNER-RUN.md#native-otp-controls). On the draft record the exact head, observed counts, independent specialist verdict, CI, Project #6 readback and a row-by-row broker, direct Auth and combined decision. Use PASS, FAIL, UNVERIFIED or NOT RUN. Keep operational receipts private. Any unproven native control stays open pending a supported solution or separate owner decision specific to that target.

No hosted acceptance, production rollout, Expo publishing or product policy changes. Keep Home locked. Device release blockers from PR #80 remain. P1 OPEN, B1 historical 5/18, B1 LIVE FROZEN, Issue #63 OPEN/BLOCKED, production Auth STRICT NO-GO.
