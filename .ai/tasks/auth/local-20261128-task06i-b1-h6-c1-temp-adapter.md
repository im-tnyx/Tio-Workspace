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

### P2 credential lifetime remediation

[PR #53 finding](https://github.com/im-tnyx/Tio-Workspace/pull/53#discussion_r4727232598) flagged an immutable API-key copy at the reviewed HEAD `932ab774e75280c9696fb793633d9ca16d705fb7`. The transport passes a request-owned key buffer into Node HTTPS. It also builds the optional Bearer header and outgoing body in mutable buffers. The request wipes these buffers on success, timeout, redirect rejection and failure. The operator key lease owns a separate buffer and clears it when the lease closes. Node HTTP serialization, TLS and the existing source strings have their own lifetimes. The implementation establishes buffer cleanup within the adapter.

The regression tests exercise Node HTTPS serialization over an in-memory socket, then exercise timeout with a late TLS event, redirect and request errors with inert request handlers. [Independent review](https://github.com/im-tnyx/Tio-Workspace/pull/53#pullrequestreview-6098269014) accepted this correction at exact HEAD `6dd39aac198cbd0f83bafe50f1a21d66c95f6af8` and raised the separate parser finding below.

### P2 response parser remediation

[PR #53 parser finding](https://github.com/im-tnyx/Tio-Workspace/pull/53#discussion_r4727334818) concerns ambiguous raw JSON accepted as user-absence evidence. `temp-auth-response-json.mjs` applies fatal UTF-8 decoding and checks decoded member names for uniqueness in every object, including objects nested in arrays. The raw HTTPS boundary retains the 64 KiB cap. The scanner bounds nesting at 64 containers before native JSON materialization. Syntax and ambiguity errors reject the response before the existing absence classifier. The send path treats the rejection as a failed response and still wipes request-owned buffers.

`temp-auth-launcher.mjs` includes the parser in the runtime manifest. The PR records the exact remediation HEAD, independently recomputed committed runtime digest, and verification evidence. Parser review remains pending on that HEAD.

### Gate 3 prerequisites

- Verify that the exact approved runtime and all manifest files match the merged tree. Establish the owner trust root independently, confirm the exact TEMP hook and Auth preflight config, and authorize a fresh, short-lived, single-run signed receipt and TEMP key provenance.
- Provide a live launcher behind a separate owner-approved invocation. It must issue and consume a single-use receipt bound to the journal dispatch ordinal, exact seed and permitted route, correlated session where required, masked key lease and original UTC and monotonic deadlines. Verify cold recovery operator handoff and keep default invocation dry.
- Gate 2 retains the hard-blocked dispatcher. Hosted gateway behavior and conditional deletion remain unverified.

## Validation

- Initial Gate 2 network-disabled Linux Docker regressions passed (Task 06I `581/581`, Task 06H `115/115`). Exact remediation HEAD evidence and its raw-byte runtime digest are recorded in the feature PR.
- The local PostgreSQL parity harness returned PostgreSQL 17.11, `18/18 POSTGRES_VERIFIED`. `npm run verify` passed token checks, typecheck, ESLint and `22/22` shell tests.
- The required App-owned check is `Commit attribution guard`. Its GitHub result and the supplemental parity/security results belong to the exact PR HEAD.

Hosted verification **0/18** · Atomic conditional deletion **UNVERIFIED** · LIVE **BLOCKED** · Production Real Auth **STRICT NO-GO**.
