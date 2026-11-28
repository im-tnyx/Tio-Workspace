# Task 06I-B1 H6-C1 — TEMP Auth adapter, Gate 2

| Field | Value |
|---|---|
| Status | `REVIEW_PENDING` · hosted execution `BLOCKED` |
| Implementation owner | Codex root |
| Previous agent | None for H6-C1 |
| Last commit agent | Codex root, exact implementation HEAD and runtime digest recorded in the feature PR |
| Approval | Written owner authorization, 28 November 2026 IST, for Stage A recovery and the Gate 2 implementation, offline verification and feature PR |
| Branch and base | `tnyx/h6-c1-temp-auth-adapter` from `f2e8b72d27faa10a4d6ca8af2e8c61d24ffcc950` |
| Target | `Tio-Tnyx-Auth-Temp` / `wvdabiwbaavfggcmpizd` · `HOOK-01` + `SESSION-01` |

## Evidence and scope

- Stage A passed on the authorized baseline. Only failed jobs of workflow `46120465900` were rerun. Attempt 2 logged PostgreSQL 17.11, `POSTGRES_VERIFIED`, 18 evaluated and 18 matched. [Actual CI job](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46120465900/job/140992329019)
- Gate 2 adds a pinned HTTPS adapter and reuses its request, sequence, deadline and response policy in the existing journal-bound offline runner. The runner retains its exact seed/session ownership checks, single shared attempt budget (8 nominal, 25 maximum, 1,000 ms spacing, zero reserve) and fail-closed recovery. A forward jump to the existing cleanup route requires durable seed ownership proof for that ordinal.
- The candidate wire method has a hard gate with no execution authority issuer. A future admission must supply a single-use journal-backed dispatch receipt with the private seed, the correlated session where applicable, the scoped key lease and the original UTC and monotonic deadlines. There is no live launcher path in Gate 2. [Merged decision packet](local-20261127-task06i-b1-h6-controlled-temp-readiness.md#next-hosted-admission-decision-packet-h6-c1--no-go)

## Changed paths

- `experiments/task06i/temp-auth-hosted-transport.mjs` and `temp-auth-hosted-transport.test.mjs` implement and test the exact TEMP transport boundary.
- `experiments/task06i/hosted-probe-runner.mjs` and `temp-auth-pilot-contract.mjs` share the policy without changing durable journal formats or authorization for other probes.
- `experiments/task06i/temp-auth-launcher.mjs` pins the adapter in the executable manifest. `temp-auth-operator-credentials.mjs` verifies digests and wipes owned opaque key buffers when the scoped lease closes.
- `.ai/current.md` and this task brief record the Gate 2 handoff.

## Review and next gate

Review the exact PR HEAD and raw-byte digest, the signed-scope boundary, request normalization, journal ownership before cleanup, the non-extending deadlines, and credential lifetime. Opaque API keys are scoped by independently confirmed owner provenance and digest binding. The key format alone does not establish project ownership. Hosted gateway behavior, session invalidation, cold recovery and conditional deletion are unverified. Reverting the PR restores the offline C0 baseline.

Review target is `im-tio`. Review verdict is pending. An exact-head approval and separate owner merge permission are required. Gate 3 requires its own owner authorization, review-to-merged-tree equivalence, fresh config readback and a new per-run authorization.

## Validation

- Network-disabled Linux Docker regressions passed on the implementation working tree (Task 06I `581/581`, Task 06H `115/115`). Exact-HEAD evidence and the raw-byte runtime digest are recorded in the feature PR.
- The local PostgreSQL parity harness returned PostgreSQL 17.11, `18/18 POSTGRES_VERIFIED`. `npm run verify` passed token checks, typecheck, ESLint and `22/22` shell tests.
- The required App-owned check is `Commit attribution guard`. Its GitHub result and the supplemental parity/security results belong to the exact PR HEAD.

Hosted verification **0/18** · Atomic conditional deletion **UNVERIFIED** · LIVE **BLOCKED** · Production Real Auth **STRICT NO-GO**.
