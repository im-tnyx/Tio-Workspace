# H6-C1 Gate 3A — TEMP Auth launcher

| Field | Value |
|---|---|
| Status | `REVIEW_PENDING` · LIVE **BLOCKED** |
| Implementation owner | Codex root |
| Previous owner | Gate 2 closed in [PR #53](https://github.com/im-tnyx/Tio-Workspace/pull/53) |
| Last commit agent | Codex root, exact HEAD and committed raw-byte digest recorded in the feature PR |
| Authority | Written owner authorization on 28 November 2026 IST for offline implementation, testing, feature PR and independent review |
| Base and branch | `0781a9e70840b686daaa34c4da733461214868f8` · `tnyx/h6-c1-gate3a-launcher` |
| Target and scope | `Tio-Tnyx-Auth-Temp` / `wvdabiwbaavfggcmpizd` · `HOOK-01` and `SESSION-01` |

## Scope and verification

- Reuse the Gate 2 HTTPS adapter, bounded duplicate-aware parser and H5 journal-backed seed/session proof. The launcher admits only an exact protected squash tree, a separately provisioned owner Ed25519 trust anchor, a fresh signed authorization and independently recorded TEMP preflight. The signed run ID claims a new local journal exactly once. Inert test receipts cannot enter native HTTPS.
- Each request takes one private receipt from its durable dispatch ordinal. The receipt binds the exact route, seed, session evidence where applicable, credential lease and original deadlines. An ambiguous response cannot provide deletion authority. The dispatch order permits eight nominal attempts, 25 hard ceiling, 1,000 ms pacing, zero cleanup reserve and zero retries. The existing journal limit is 512 events / 256 KiB.
- Gate 2 review, merge and runtime evidence are in its [archive](../../archive/2026/local-20261128-task06i-b1-h6-c1-temp-adapter.md#merged-closeout). Record the Gate 3A exact-HEAD test results, runtime digest and independent disposition on the feature PR.
- Reviewed provider contract sources. The Admin create contract and token hook describe the relevant user and claim semantics. Gateway acceptance of the caller-supplied UUID and credential class and same-provider local logout semantics still need the separately authorized TEMP pilot. [Changelog](https://supabase.com/changelog.md) · [Admin create](https://supabase.com/docs/reference/javascript/auth-admin-createuser) · [API keys](https://supabase.com/docs/guides/getting-started/api-keys) · [Access token hook](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook) · [Sign-out](https://supabase.com/docs/guides/auth/signout)

## Focused security review follow-up

- The native adapter adds monotonic spacing at `request.end()` after TLS is ready. The journal continues to account for the earlier reservations and dispatch markers. The send path revalidates the consumed receipt, active lease, deadlines and original signal after waiting. [Pacing finding](https://github.com/im-tnyx/Tio-Workspace/pull/54#discussion_r4727712628)
- The dispatch receipt retains the runner's signal. Aborting disposes the listener, clears a pending pacing timer, destroys the native request and wipes adapter-owned request buffers as the promise settles. The existing journal retains unresolved effects from any recorded dispatch. [Cancellation finding](https://github.com/im-tnyx/Tio-Workspace/pull/54#discussion_r4727712629)
- Inert socket regressions observe the send timestamps, exercise cancellation during TLS and pacing, and verify that the original deadline and receipt can still deny the send. Independent exact-HEAD re-review remains pending. [Independent findings](https://github.com/im-tnyx/Tio-Workspace/pull/54#pullrequestreview-6098808247)

## Gate 3B operator runbook — gated

1. After independent exact-HEAD approval and a separate owner-authorized Gate 3A merge, verify the PR feature tree and squash tree are identical. Recompute the manifest over the exact merged checkout and match its reviewed digest. Preserve local access to the reviewed feature commit object and the squash parent. Use a clean, access-controlled LF checkout on Linux, a trusted Node/Git toolchain, and a named non-root operator. Use a dedicated canonical operator-owned private journal directory outside the checkout. Keep journal files for replay protection and recovery.
2. Obtain separate owner authorization for TEMP preflight and the single bounded execution. Verify the seven Phase B Auth settings, hook source and invoker grants, target ownership, and key provenance with independent sanitized evidence. Preserve the catalog evidence digest. Stop if drift occurs. [Phase B evidence and decision packet](local-20261127-task06i-b1-h6-controlled-temp-readiness.md#next-hosted-admission-decision-packet-h6-c1--no-go)
3. Through a separately authenticated owner channel, provision the public Ed25519 SPKI fingerprint and trust record through a system administrator in `/etc/tio-workspace/temp-auth-live-trust.json`. The file and parent directories must be root-owned, canonical, and non-writable by other users. The trust record fields are `ownerPublicKey`, `ownerKeySha256`, `operator`, `journalDirectory`, `baseHead`, `reviewedHead`, `mergedHead`, `runtimeDigest`, and `tree`. Independently match the public fingerprint before provisioning. The operator cannot select a trust file on the CLI.
4. For the separately approved run, prepare a new owner-signed Ed25519 envelope with `statement`, `signature` (canonical unpadded base64url), and `preflight`. Canonical payload and preflight helpers are in [temp-auth-live-admission.mjs](../../../experiments/task06i/temp-auth-live-admission.mjs). Bind purpose `TEMP_AUTH_HOOK_01_SESSION_01`, exact reviewed/merged identities, operator, a fresh `h4-` UUIDv4 run ID, canonical journal-directory digest, and both opaque key digests. Use canonical UTC timestamps. Authorization duration is capped at 15 minutes and dispatch expiry is also capped at five minutes after preflight observation. Keep the envelope in an operator-owned private regular file. The envelope contains key digests only.
5. Only after the above authorization and provenance checks, run `node experiments/task06i/temp-auth-launcher.mjs --live <absolute-private-envelope-path>` from the verified checkout. Enter both TEMP keys through the masked TTY. The launcher reports only run ID, named recovery operator, status and request accounting. Default invocation is a dry run. Reject any misbinding or expiration. The pilot tests provider-confirmed local session logout and exact seed absence. Access-token invalidation and atomic conditional deletion remain unverified.
6. On `RECOVERY_REQUIRED`, preserve the journal and sanitized run receipt. Run local `--inspect-journal <absolute-journal-directory> <run-id>` to inspect durable obligations. Route unresolved identity/session/deletion evidence to the named operator and owner for separate recovery authorization. Leave the consumed run ID and journal intact. Reopening cannot recover secrets, replay the original authorization or grant deletion authority.

No Gate 3B preflight, independent key provisioning, live signing or hosted execution has been performed for this slice.

**Gate 2 MERGED · Hosted verification 0/18 · Atomic conditional deletion UNVERIFIED · LIVE BLOCKED · Production Real Auth STRICT NO-GO.**
