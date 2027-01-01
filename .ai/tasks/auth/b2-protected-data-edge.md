# Local B2 protected data and Edge authorization

Status: implementation in progress. Implementation owner: Codex root. Previous agent: none. Base `078448a3be0b71a4c8ae692ed16887f1e493f0eb`.

Owner authorized a bounded disposable protected-resource and Edge slice under `docs/30-NATIVE-AUTH-CONTRACT-AMENDMENT.md`. Use fixed ownership-scoped operations, live provider validation, exact admitted UUID/session, server eligibility, private account restriction and current authorization revision. The database transaction must lock and recheck authorization state before a protected mutation. Keep server credentials least-privileged, direct clients denied, uncertain-write operation readback available and Home locked. Existing PR #77 profile and credential lifecycle stay intact.

Acceptance requires deterministic and actual pinned-provider tests, negative cross-account/session/restriction/revision cases, database privilege and transaction readback, private sanitized evidence and independent security review. No hosted Supabase changes, Storage, device-store work, workout upload, production migration, Expo activation or B1 execution-tool changes. P1 OPEN, Issue #63 OPEN/BLOCKED, B1 LIVE FROZEN, historical hosted evidence 5/18 and production Auth STRICT NO-GO.
