# GitHub Project governance and operations

**Status:** Repository tracking policy; live Project configuration must be verified separately. No privileged automation is enabled by this document.

[Agent contract](../AGENTS.md) · [Task lifecycle](../.ai/tasks/README.md) · [PR workflow](../docs/11-PR-REVIEW-WORKFLOW.md) · [Docs hub](../docs/00-INDEX.md)

## Ownership and authority

From 2027-01-01, apply the [current review decision](../AGENTS.md#12-git-pr-merge-and-post-merge-discipline). Pending formal `im-tio` or supplemental Copilot review alone does not justify Blocked. Record only evidenced approval decisions. Preserve prior classifications and historical reviews in their original context.

- Repository: `im-tnyx/Tio-Workspace`; default branch: `main`.
- Personal Project: [Project #6](https://github.com/users/im-tnyx/projects/6); owner: `im-tnyx`.
- The owner controls scope, acceptance, permissions, configuration and security decisions. The authorized implementation owner maintains tracking; independent reviewers inspect and report.
- `AGENTS.md` governs agent conduct. Actual source/configuration and GitHub establish behavior, commits, review and checks; accepted canonical docs establish requirements. The Project summarizes these sources and cannot override them.
- Read-only requests permit no Project or repository writes. Missing access does not permit a second tracker, duplicate item, credential change or inferred approval.
- Changes to protected `AGENTS.md` or the PR template still require the existing owner/admin exact-PR-and-HEAD integrity approval through the trusted environment before the guard can pass. Preparing this documentation PR does not grant that approval; see [the attribution guard](../docs/26-COMMIT-ATTRIBUTION-GUARD.md).

## Verified baseline and configuration inventory

Audit date: **2026-12-02**. The bounded audit receipt is [the governance archive proposal](../.ai/archive/2026/local-20261202-github-project-governance.md). Refresh this inventory when access changes; do not treat the requested configuration below as observed.

| Surface | Observed result |
|---|---|
| Repository / local checkout | Public repository; `main` at `bfff671d0b36a445bdee592a6e5b2124fd675779`; initial worktree clean, no stash, one worktree; live `main` matched |
| GitHub identity | Authenticated CLI account `im-tnyx`; after owner-completed authentication, personal Project read and bounded writes/readback succeeded |
| Project API / visibility | Private, open Project; `viewerCanUpdate=true`. Initial missing-scope failure was superseded by the 2026-12-02 authenticated audit |
| Existing views and filters | Ten views verified; private names/filters omitted; no view or filter changed |
| Existing fields/options | Eight governance fields verified as single-select; private schema identifiers/snapshots omitted; no schema changes |
| Items, archived items, duplicates | Complete explicit `ARCHIVED` + `NOT_ARCHIVED` query: 29 items, zero archived, no duplicate content IDs or draft task identifiers; no item created |
| Built-in workflows | Authenticated UI plus API verified; merge rule disabled to prevent unconditional overwrite of Blocked; detailed receipt below |
| PR #62 / Issue #63 | PR merged at the `main` SHA above; Issue open with `gate:blocked`, security-review and owner-approval labels |
| Main Protection | Ruleset `27218050` active; strict App-owned `Commit attribution guard` (`5032971`), one approval, stale approval dismissal, thread resolution, no bypass actors |
| Existing local tracking | No Project guide/sync workflow or duplicate tracking policy found in scoped tracked files; stale Auth continuity remains a separate closeout |

Historical item/description readback: **2026-12-02T05:09:44Z**, 46/46 intended updates verified, item count still 29. A GitHub HTTP 502 left a partial update; field-level readback identified 21 applied operations and the remaining 25 were recovered in small idempotent batches. No successful response was assumed after the timeout. The task receipt preserves the initial denied-access history separately.

### Post-merge verification and acceptance - 2026-12-02

PR #64 merged at `3ef86e53956b9c209d7ad766019630a68ea5651f`; all four applicable post-merge workflows succeeded. Main Protection remains strict/App-owned with empty bypass actors. The owner removed the temporary exact-HEAD approval; its exact endpoint returns HTTP 404 while the environment remains readable.

Current complete readback preserves all 29 existing items, zero archived items, 24 field definitions including eight governance fields, ten views and three enabled workflows. Existing item values, field definitions, views and workflow flags match the prior verified snapshot. PR #64 now has Status Verification, Approval Approved and Evidence Offline Verified; Issue #63 stays OPEN/Blocked. The older Blocked/pending-review rows below are historical pre-merge observations, not current PR #64 status.

Historical pre-owner-scope assessment: fresh-host checks and controlled automation behavior were not established by policy/configuration files. The owner subsequently accepted the narrower Codex explicit-loading/manual Project scope, with Claude/Cursor DEFERRED_BY_OWNER and untested capabilities UNVERIFIED. The [governance archive proposal](../.ai/archive/2026/local-20261202-github-project-governance.md) is in PR #66; it is effective only after separate review/merge authorization, successful CI and post-merge Project readback. No Project Done transition is justified before those gates. Privileged/live synthetic tests require separate owner authorization.

### Verified schema/view summary

Ten existing views and the eight required governance fields were verified without changes. Public receipts retain only this summary and the approved policy vocabulary below; private view names, filter queries and exhaustive live schema snapshots are not copied here. Re-discover current options through authorized API access before any write.

Status, Priority, Area, Phase, Environment, Risk, Approval and Evidence are single-select fields. The public lifecycle uses the verified Status labels below; Approval/Evidence are classifications, not free-text receipts. Keep supporting references sanitized. `Offline Verified` on a documentation PR covers local checks only, never hosted Auth or another scope's acceptance. Other planning fields were preserved.

## Lifecycle and acceptance

These names match the verified live Status options. Revalidate before later writes; do not silently create/rename schema or reinterpret a materially different option. An owner decision resolves incompatible schema.

| Status | Entry evidence | Next transition |
|---|---|---|
| Backlog | Discovered work, no execution approval | Planning after triage |
| Planning | Objective, criteria and dependencies being prepared | In Progress only with bounded authorization |
| Ready | Scoped prerequisites prepared and execution authorization recorded | In Progress when the authorized owner starts |
| In Progress | Authorized owner actively executing | In Review, or Blocked on unmet prerequisite |
| In Review | Reviewable diff and recorded review request | In Progress for fixes; Verification after authorized merge |
| Verification | Merged result or evidence awaits applicable acceptance | Done only after all applicable gates; Blocked if a prerequisite fails |
| Awaiting Owner Approval | Applicable technical acceptance complete; distinct owner decision remains | Proceed only after the recorded scope-specific decision; unresolved security prerequisites still mean Blocked |
| Blocked | Explicit unresolved dependency/security/approval/evidence gate | Resume at the evidenced prior stage after authorized resolution |
| Done | Acceptance, applicable independent review, validation and post-merge receipt complete; owner acceptance where required | Reopen at Verification/Blocked if evidence is invalidated |

The ordinary path is Backlog → Planning → Ready → In Progress → In Review → Verification → Done, with Awaiting Owner Approval when a distinct decision remains. Blocked can interrupt any stage. Record the prior stage and blocker; neither merge nor an automatic workflow clears it. Keep a merged PR's code outcome distinct from the parent security-gate Issue. Issue state, local task state and Project Status are different facts.

## Field contract and ownership

Read actual field types and option IDs on each reconciliation. For a missing field, record the missing name and pending owner configuration; never write into a similarly named field as a guess. Public fields contain only sanitized summaries.

| Field | Source / writer rule |
|---|---|
| Status | Implementation owner, from verified lifecycle evidence; Blocked takes precedence |
| Priority | Owner triage (`P0`–`P2` or actual approved scale); agents preserve existing values unless explicitly authorized |
| Area | Affected product/technical owner from approved scope, not a directory-name guess |
| Phase | Accepted roadmap/approval; phase label is not implementation permission |
| Environment | Actual evidence target, e.g. documentation, offline, disposable hosted, production; never promote one into another |
| Risk | Owner/security assessment; unresolved Critical/High risk cannot be downgraded for progress |
| Approval | Verified classification only; supporting specific owner decision, reviewed SHA and scope in the linked record; never an agent-created sign-off |
| Evidence | Verified classification only; sanitized receipt/check/review links and limitations in the linked record; private evidence stays private |

Public task metadata records a sanitized Project alias, permitted public Issue/PR links, branch/HEAD, implementation owner, minimal blocker/prior-stage summaries, sync time in ISO 8601 with timezone and next authorized action. Raw private identities are transient API inputs, never public receipt fields. Use `SYNCED` only after readback, `NOT_APPLICABLE_READ_ONLY` for a read-only review and `PROJECT_SYNC_PENDING` when required writes cannot be verified. Keep successful sync time distinct from a failed attempt.

## Public receipt sanitization

This repository and its PR descriptions/comments are public sinks. Discovery/readback can require private identifiers; authorization to operate on a private Project does not authorize publishing its identifiers or metadata.

- Use raw private Project, item, field, view, workflow and draft node IDs only in transient authorized API operations. Do not persist them in repository files, PR descriptions/comments, tracked task/archive records, examples, screenshots or public logs/artifacts. Do not create a tracked mapping, cache or API-response dump.
- Public references use sanitized aliases such as **PR #64 tracking item**, permitted public Issue/PR URLs, approved Project landing-page references such as **Project #6**, and minimal verification summaries. A Project landing page is not a private item link. Do not include item/deep URLs, query parameters/fragments carrying internal IDs, private draft titles/bodies, unapproved view/filter/schema snapshots, evidence locators/digests, private operational paths or sensitive metadata. Encoding or hashing an ID does not make a permitted public alias.
- Discover actual identity/schema afresh through authorized access, match the existing item and compare readback privately. Publish only approved field names/classifications and verification summaries; keep raw IDs out of public before/after receipts. Do not open unrelated private evidence merely to fill a receipt.
- Before commit or external publication, scan the complete changed-file set, examples, PR title/body and planned review reply for node-ID patterns and private/deep URL forms, credentials, personal data and operational details. Review every match semantically; a zero pattern count is not proof that arbitrary sensitive metadata is absent. Use placeholders in procedure examples and permit only explicitly approved public references.
- Apply the same boundary to task templates, handoffs, archive moves, failed-sync recovery and future automation. If a safe public summary cannot be produced, retain `PROJECT_SYNC_PENDING` with a sanitized blocker; never copy private state as a workaround.
- If an identifier was published, remove it from the latest tree and editable descriptions, verify the correction, and disclose the historical limitation without repeating the value. Removal does **not** erase prior Git commits, review text, caches or copies. Preserve history unless the owner separately authorizes a coordinated rewrite; no force-push or silent purge.

## Discovery, deduplication and synchronization procedure

1. Verify repository, branch/HEAD, current task ownership, explicit objective and excluded operations. Compare remote and local state without overwriting user work. Read the task and relevant canonical docs only.
2. Verify authenticated identity and Project capability. Enumerate fields/options, all item pages and archived matches. Match Issue/PR node ID or canonical URL first; for drafts use the stable task ID plus title and scope. Search both active and archived records. If archival coverage is unavailable, defer new-item creation.
3. Reuse the existing item. Hold its raw identity only transiently for API operations; record a sanitized alias and permitted public reference. A PR item and its parent Issue may intentionally be separate; cross-reference their different acceptance scopes. Do not merge/archive/delete suspected duplicates without owner disposition.
4. Compare current values with the authorized transition. Compute a minimal before/after plan, preserving owner priority, risk and approval references. Stop on another writer's conflicting changes; refresh rather than apply a stale plan.
5. Update only authorized fields and sanitized descriptions/criteria/blockers. Keep a field-by-field receipt so a partial write is recoverable. Never publish raw private drafts, logs, operational paths, credentials, health data or private evidence provenance.
6. Read back the exact item and fields; compare expected values and linked content transiently. Record only timestamp, actor, sanitized alias, permitted public references, relevant public SHA and minimal before/after verification summary. Apply the public receipt boundary; no readback means pending, not success.
7. Repeat at material execution/review/blocker transitions and pre-handoff. After verified merge and relevant checks, reconcile PR and parent Issue independently before accepting or archiving the local task.

For denied access, a timeout, deleted item, missing option or partial update: record `PROJECT_SYNC_PENDING`, fields still pending, safe retry target and next action in the task/PR. On recovery, rediscover and compare before retrying; never create a replacement merely because a request timed out. Never report the whole task Complete while mandatory reconciliation is pending.

## Issue, PR and draft handling

- Public Issues define sanitized objectives and acceptance. Use `Refs #63` for the unresolved identity readiness gate. Do not use automatic closing keywords, Development auto-close links, or any status automation that closes it.
- PRs carry actual diff/review/check evidence. Merged code may still be in Verification or Blocked; it is not hosted acceptance, release or production authorization.
- Drafts remain inside the existing Project visibility/access boundary. Verify visibility before writing; never convert a private draft to a public Issue by copying its body. Public tracking may link only to an access-controlled receipt that the owner permits, with no sensitive identifiers or contents.
- Read-only reviewers can identify mismatches and suggest changes but cannot synchronize them. The implementation owner records the reviewed SHA/verdict and performs any separately authorized update.

## Required built-in workflow configuration

**Policy targets:** the observed before/after configuration is recorded immediately below this table. Inspect every enabled workflow, including workflows absent from this table. Preserve safe existing configuration. [GitHub's built-in workflow guide](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations) explains the settings surface; defaults are not evidence of this Project's configuration.

| Workflow / setting | Required target | Guardrail |
|---|---|---|
| Auto-add to project | ON | Restrict filter to this repository and approved item scope; deduplicate by content ID |
| Auto-add sub-issues | ON where supported | Preserve hierarchy; do not expose private children |
| Item added | Backlog | Initialization only; verify it cannot reset an existing Blocked item |
| Pull request merged | Verification | Only safe when unresolved blockers cannot be overwritten; otherwise disable and reconcile manually |
| Item closed / reopened / PR linked | OFF unless a safe mapping is verified | Closing/linking cannot set Done or clear security blockers |
| Auto-close issue | OFF | No status-driven closure of gated Issues |
| Sync with issue status | OFF | Project movement cannot close/reopen Issue #63 |
| Auto-archive | OFF | Retention policy requires owner approval |

If an unconditional merged → Verification rule would overwrite Blocked, **disable that rule and use manual reconciliation**, documenting the justified difference. Do not keep an unsafe rule merely to match the requested toggle. Workflows are not acceptance gates. Capture before/after settings for every change. Before enabling status automation, verify behavior with an owner-approved non-sensitive test; never use Issue #63 as a destructive test target.

### Observed workflow reconciliation — 2026-12-02

| Setting | Before | After / evidence |
|---|---|---|
| Auto-add | ON | ON; verified scoped to this repository; private filter details omitted |
| Auto-add sub-issues | ON | ON; preserved |
| Item added | ON → Backlog | Preserved; only issues/PRs selected |
| Pull request merged | ON → Verification, unconditional | **OFF**; UI exposed only the status setter, no blocker condition. API readback confirms disabled; authorized manual reconciliation sets Verification or retains Blocked |
| Auto-close | OFF | OFF; preserved |
| Sync with issue status | OFF | OFF; authenticated UI readback |
| Auto-archive | OFF / not configured | Preserved; no saved enabled workflow |
| Item closed / PR linked | OFF | OFF; preserved; API readback |
| Item reopened / code changes requested / code review approved | Not configured/enabled | Preserved; no enabled workflow instance |

Enabled workflow count changed from four to three. No synthetic PR merge/closure was executed; configuration readback is not an end-to-end event test. No workflow can automatically promote a task to Done in this observed configuration. Schema and field permissions are unchanged.

## Reconciliation queue

These targets come from the 2026-12-02 owner request. Metadata and descriptions were reconciled after current item discovery; security acceptance itself remains separately gated.

| Existing item | Required reconciliation / acceptance |
|---|---|
| SEC-05 | Blocked, P0, Critical; preserve actual unresolved security dependency and owner acceptance requirement |
| SEC-06 | Blocked, P0, Critical; preserve actual unresolved security dependency and owner acceptance requirement |
| EVID-02 | Planning, P0, High unless current evidence justifies Blocked; record provenance/acceptance gaps |
| DOC-02 | Planning, P1, Medium unless newer verified lifecycle evidence supersedes it |
| DOC-01 | Reconcile documentation against live state; do not infer Done from a merge |
| EVID-01 | Verify private evidence provenance within its authorized private boundary; public tracking contains no private evidence |
| PR #62 | Merged code enters Verification; retain Blocked if an applicable prerequisite is unresolved |
| Issue #63 | Open and Blocked while identity security readiness is incomplete; separate owner go/no-go remains required |

Descriptions must state objective, acceptance criteria, dependencies, evidence limitations and next permitted action. If these would require inspecting prohibited private evidence, leave provenance verification pending with an owner-controlled private review step.

Verified readback: SEC-05/06 = Blocked/P0/Critical; EVID-02 = Planning/P0/High; DOC-02 = Planning/P1/Medium. All four now have objective, criteria, blockers/next action and all eight governance fields, with Approval/Evidence Pending. DOC-01 stays Planning with existing text retained and a scoped governance reference appended. PR #62 stays Verification; Issue #63 stays OPEN/Blocked. PR #64 is Blocked/P1/Docs/Phase 0/Local/Medium, Approval Pending and Evidence Offline Verified because formal review and protected-file approval remain pending.

EVID-01's existing historical Done/Offline Verified state was retained, not newly accepted. Its private draft contains provenance, digest and acceptance-reference metadata; no private locator, digest, body or underlying evidence is published here. Underlying artifact existence/integrity and renewed owner acceptance were not reverified under this task's prohibition on opening private evidence. Any missing private acceptance confirmation remains an owner-controlled follow-up, not an invented PASS.

## Local and cloud agent integration

Keep policy in `AGENTS.md`; adapters only load or point to it. An instruction file is guidance, not enforced remote synchronization or proof that a product loaded it.

| Agent | Entry point and verification |
|---|---|
| Codex | Root/nested `AGENTS.md`; this session received the root contract. Check instruction discovery/size limits and overrides in each execution environment |
| Claude Code | `CLAUDE.md` is inert and does not import instructions. Explicitly load trusted `AGENTS.md` and this applicable guide from a protected base or independently reviewed commit before work; verify the loaded source in the actual session |
| Cursor | Root `AGENTS.md`; existing `.cursor/BUGBOT.md` and `.cursor/config/` are review configuration, not proof that coding Agent loaded policy or Project permissions |
| GitHub Copilot | `.github/copilot-instructions.md` points to the contract and this guide; verify custom instructions are enabled for the chosen coding/review surface |
| Other local/cloud agents | Explicitly load `AGENTS.md` and this guide at task start; if loading cannot be verified, report it and do not claim compatibility |

Do not rely on instruction text supplied by an untrusted PR head as the review authority. Explicit trusted-source loading is a required procedure, not an implemented host/runner enforcement claim. If the session cannot verify loading, report the limitation before code or external writes.

No agent login, credential discovery, global configuration or new service installation is performed for compatibility. Claude/Cursor/Copilot end-to-end startup and automatic Project sync are **not tested** by adding these files. Local/cloud credentials and permissions differ; cloud agents must independently discover access and use the pending fallback.

Official references inspected on 2026-12-02: [Codex instruction discovery](https://developers.openai.com/codex/guides/agents-md), [Claude instruction imports](https://code.claude.com/docs/en/memory), [Cursor rules](https://cursor.com/docs/context/rules), [Copilot repository instructions](https://docs.github.com/en/copilot/customizing-copilot/adding-repository-custom-instructions-for-github-copilot). The Cursor URL redirected during inspection; actual installed Cursor loading still requires an in-product check.

## Authentication and least privilege

Use an already authorized connector/CLI or authenticated UI. Project capability is separate from repository admin access. For classic-token API use, GitHub documents `read:project` for queries and `project` for mutations; confirm support/permissions for this **personal** Project before selecting any token/App approach. Do not assume an organization App or repository `GITHUB_TOKEN` can update it. See [Projects API authentication](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects).

Owner-managed scope changes, token provisioning and App installation require separate authorization. Never read or print token material, credential stores, sessions or browser profiles. Store future automation credentials only in an approved secret manager, never a task, tracked file, command argument or PR. A read-only audit must not perform a write probe; an authorized field update plus readback can establish bounded write capability without creating a test duplicate.

## Advanced automation proposal — not enabled

**Decision:** Do not add `.github/workflows/project-sync.yml` now. Manual synchronization and safe built-ins should be verified first. A privileged workflow is justified only by demonstrated recurring gaps and separate owner approval of this plan.

1. **Identity:** confirm a supported personal-Project credential model, minimum Project write permissions, repository metadata read and rotation/revocation owner. Repository checkout permissions are separate; broad repository writes are unnecessary.
2. **Trusted input:** accept only allowlisted repository/item IDs and event types. Never execute PR-head code, scripts, package installs, expressions or shell-interpolated titles/bodies with a credential. Fork payloads and comments are untrusted. Any privileged event handler uses protected-base code only.
3. **State engine:** compute transitions from fresh API state and approved acceptance receipts. Blocked and unresolved approval/evidence gates override merge/close events. Never close Issues or infer Done from checks alone.
4. **Idempotency:** key by Project ID + content node ID; paginate active/archived items. Serialize by item, re-read before mutation, reject conflicting changes, and record partial writes. Event IDs plus expected before/after values prevent duplicate replay.
5. **Dry run:** default to no mutation; show sanitized field-level plans. Initial supported transitions require owner review, including merged-but-blocked and duplicate/archived cases.
6. **Failures:** bounded retry/backoff for transient failures; scope/schema/authorization errors become `PROJECT_SYNC_PENDING`. Emit a sanitized summary and existing task receipt; never create a new Issue on each failure or hide a denied operation.
7. **Audit:** raw event/content/item IDs are transient internal inputs only. Public receipts contain timestamp, actor, sanitized alias, permitted public references, source SHA and minimal verification summary. No raw private IDs, private/deep URLs, bodies, API dumps, tokens or operational evidence in public artifacts. Any persistent private audit design needs separate owner-approved storage/access/retention; it is not implemented or authorized here.
8. **Acceptance:** test duplicate/replayed/out-of-order/fork events, missing scopes/fields, concurrent writers, partial update, blocked merge, gated Issue closure prevention, private draft visibility and readback failure using approved synthetic fixtures.
9. **Disable/rollback:** owner disables the workflow and revokes its credential, preserves audit receipts, compares current values and restores only known incorrect tracking fields. Never reopen/close Issues, delete items or weaken Main Protection as rollback side effects.

## Definition of Done and handoff

- Verified item identity, complete discovery and no newly introduced duplicates.
- Field values and descriptions match approved scope and current evidence; gated Issue #63 stays open/Blocked.
- All applicable independent review, required checks, owner decisions and post-merge acceptance are recorded separately.
- Workflow configuration is observed and safe, or its limitation is explicit; no claim that repository instructions enforce hosted settings.
- Sync readback, timestamp and receipt are recorded before handoff; pending synchronization keeps the overall task incomplete.
- Public diff contains no sensitive evidence or credentials. Production Real Auth remains at its independently verified readiness state; no Auth probes, Supabase/RLS/migrations or installer operations are authorized here.

Next writer must reconcile the receipt with live state before acting. Merge, deployment and privileged automation still require separate owner authorization.


## Tool routing procedures

These procedures support [AGENTS.md](../AGENTS.md), which retains the mandatory routing and approval rules. Moving this detail does not authorize any future feature or service.

Before nontrivial work: **discover available tools and installed skills**; match them to the task, read their authoritative instructions/`SKILL.md` and relevant references, then use the appropriate capability. A skill is a **procedure**, not proof that its service is configured.

| Work type | Preferred specialist workflow | Required safeguard |
|---|---|---|
| Repository/PRs/issues | Connected GitHub tooling; inspect branch, changed files, reviews and checks | Don't invent Git/CI state or merge without approval |
| Documentation/architecture | Repository standards, Markdown/link/diagram checks; documentation tools when artifact requested | Cross-link canonical specs; avoid duplicate sources of truth |
| Expo/React Native (Phase 1.1 shell exists; future slices gated) | Check actual package versions and Expo/React Native official docs; matching specialized skill if available | No new app implementation without slice-specific owner approval; both platforms reviewed |
| Supabase Auth / Edge Functions (future) | **Use the Supabase skill when available**, consult current Supabase docs/changelog and connected project tools | Client has only publishable key; secrets and privileged calls server-side |
| Supabase Postgres/RLS (future sync only) | Supabase + Postgres best-practice skill when available; migration/RLS review | No default workout upload; owner-scoped RLS and negative tests |
| Local SQLite / SQLCipher (future) | Verify Expo SQLite native-build feasibility, encryption and OS secure-key lifecycle using current docs | Never promise encryption before native verification |
| UI/accessibility (future) | [Design rules](../DESIGN.md), visual/a11y QA and appropriate available tools | Preserve non-visual UI by default; verify real devices/screens |
| AI plan generation (later) | Versioned contract/security evaluation, provider-specific skill if installed | Edge Function authorization, quotas and user-reviewed local draft |
| Drive/iCloud backup (later) | Provider-specific current docs and matching integration skill if available | Explicit opt-in, independent recovery secret and fresh-device restore test |

**Rules for skill selection:**

- **Do not use project-specific Tio Ledger / tio-world / unrelated-product orchestrator skills** to manage Tio Workspace. Their repositories, languages, source paths and approval models are different.
- Do not claim a Tio Workspace-specific skill exists unless it was actually discovered. Do not install/connect a new external service or create credentials without user consent.
- Prefer official docs and relevant specialized skill over outdated examples; validate version-sensitive API/config guidance when implementation is approved.
- If a required skill, repo connection, test environment, simulator or native device is unavailable, state the limitation and complete only a safe, verifiable subset.
- Record useful skill/tool choices and their actual outputs in the task/PR; don't claim a skill ran because it was listed.

## Session bootstrap flow

[AGENTS.md startup rules](../AGENTS.md#2-session-bootstrap--how-to-operate-with-only-follow-agentsmd) remain mandatory; this diagram is supporting procedure.

```mermaid
flowchart TD
  A["Read AGENTS.md"] --> B["Read .ai/current.md"]
  B --> C["Verify live repo, issue, PR, HEAD"]
  C --> D{"Approved task exists?"}
  D -->|No| E["Documentation / decision review only"]
  D -->|Yes| F["Read one task brief + relevant canonical docs"]
  F --> G["Discover + load relevant skills"]
  G --> H["Focused change + validation"]
  H --> I["PR review + owner merge gate"]
  I --> J["Post-merge verification / task handoff"]
```

## Scoped validation reference

The normative [validation matrix remains in protected AGENTS.md](../AGENTS.md#11-validation-matrix--honest-evidence-only). This unprotected operations guide cannot change or waive its Auth/session, account-isolation, encryption, recovery or other minimum checks. Changing protected policy still requires the existing exact-PR/HEAD integrity approval. No guard-path coverage was added or assumed for this guide.


## Owner-scoped Codex/manual rollout closeout - 2026-12-02

[Owner decision](https://github.com/im-tnyx/Tio-Workspace/pull/65#issuecomment-7337763936): Codex is active primary; Claude/Cursor DEFERRED_BY_OWNER / RUNTIME_UNVERIFIED, with governance verification on future first use. Compatibility instructions/configuration remain intact; no activation or credit/subscription change. Copilot review is supplemental unless an applicable gate explicitly requires it.

PR #65 merged at `b3da8ef5ce75fa3925ab05d89f8c93723cb0329b`; all four actual post-merge workflows succeeded. Explicit instruction reading and observed manual Project operations have evidence; automatic filesystem loading/synchronization and untested advanced automation behavior remain UNVERIFIED. Advanced automation acceptance is required before that separately approved capability is enabled or expanded; scoped documentation completion cannot clear separate Auth, provenance, installer or guard adversarial gates.

Reconcile the [governance archive proposal](../.ai/archive/2026/local-20261202-github-project-governance.md) and exact readback after PR #66 merge before applicable Project Done transitions. The prior rejected Done mutation did not execute or get bypassed. Issue #63 must stay OPEN/Blocked; no Auth/security acceptance follows from documentation merge.
