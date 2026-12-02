# GitHub Project governance and multi-agent setup

| Field | Value |
|---|---|
| Status | Ready for Review; Project metadata SYNCED; overall REVIEW with formal review, protected-file approval and private acceptance follow-up pending |
| Objective | Establish one canonical Project tracking procedure integrated with existing approval, review and task lifecycle gates |
| Implementation owner | Codex root, authorized documentation/Project governance slice only |
| Previous agent | None for this slice; no transfer of Auth implementation ownership |
| Last commit agent | Codex root; owner-attributed replacement `76d84b7023d0f11c5927f81eed6024ae75adbb07` verified before this review follow-up; final full HEAD/check results are recorded on PR #64 |
| Tracking / approval | Owner's 2026-12-02 pasted “GitHub Project Governance & Multi-Agent Setup” request in the current chat; documentation changes, focused branch/PR and bounded Project reconciliation authorized |
| Project item | Sanitized alias: PR #64 tracking item in [Project #6](https://github.com/users/im-tnyx/projects/6); existing item reused, no new item |
| Linked Issue / PR | [Draft PR #64](https://github.com/im-tnyx/Tio-Workspace/pull/64); Refs [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63), a separate security gate that remains open/Blocked |
| Project Status / prior stage | Blocked; prior observed stage Backlog; reviewable PR is held by required guard/formal-review prerequisites |
| Priority / Area / Phase / Environment | P1 / Docs / Phase 0 / Local; verified from existing PR #64 item after reconciliation |
| Risk / blockers | Medium; protected AGENTS/PR-template changes need owner/admin exact-PR-and-HEAD guard approval; formal review and owner merge authorization pending |
| Approval reference | Current written owner request, Phases A–F; privileged automation and credentials expressly excluded |
| Evidence reference | Evidence = Offline Verified for documentation/local checks only; Approval = Pending. Sanitized audit below and [Project guide](../../../.github/PROJECTS.md); no new security acceptance |
| Last successful Project sync | 2026-12-02T05:09:44Z, actor im-tnyx via authorized Codex root reconciliation; all 46 intended updates read back |
| Latest sync attempt / result | 2026-12-02T05:09:44Z; SYNCED for bounded metadata/descriptions; initial PROJECT_SYNC_PENDING history retained below |
| Pending reconciliation / next authorized action | Reverify final PR HEAD/checks and obtain independent review; owner-controlled private provenance acceptance and exact-HEAD guard approval remain separate prerequisites |
| Branch / inspected base | `docs/github-project-governance` / `bfff671d0b36a445bdee592a6e5b2124fd675779` |
| Created / updated | 2026-12-02 |

## Scope and boundaries

In scope: required Project policy/guide, task fields and state mapping, PR/post-merge integration, minimal agent loading references, live Project audit/reconciliation and a reviewable PR. No new Auth, installer, hosted probe, migration, Supabase configuration, RLS, deployment, credential, App installation, privileged workflow, branch deletion or merge. The owner separately supplies any Project access; the agent does not change credentials/scopes.

Keep [AGENTS.md](../../../AGENTS.md) authoritative. Read [workflow rules](../../core/workflow-rules.md), [PR workflow](../../../docs/11-PR-REVIEW-WORKFLOW.md), [post-merge](../../../.github/POST-MERGE-SYNC.md), [DoD](../../../docs/15-DEFINITION-OF-DONE.md) and [documentation standards](../../../docs/13-DOCUMENTATION-STANDARDS.md).

## Initial audit

- Correct Git root/remote: `G:/projects/Tio-Workspace`, `https://github.com/im-tnyx/Tio-Workspace.git`; default `main` confirmed through GitHub. Initial `main` and live remote `main` both `bfff671d0b36a445bdee592a6e5b2124fd675779`.
- Clean tracked/untracked worktree; no stash; exactly one worktree. Four historical local branches have gone upstreams; retained without changes. No open PR returned by live repository search.
- No incoming/outgoing local differences at baseline. No user changes overwritten. Scoped tracked-file searches found no existing Project guide, sync workflow or duplicate Project lifecycle implementation.
- Existing local agent review configuration: `.cursor/BUGBOT.md`, `.cursor/config/bugbot.yaml`, `.cursor/config/security-reviewer.instructions.md`; tracked and visible remotely. No repo-local untracked instruction/config files found by non-ignored inventory. Protected global stores, ignored private evidence and credentials were not inspected; their contents are outside the audit claim.
- `.ai/current.md` and the PR #62 Auth task retain pre-merge statements. GitHub verifies #62 merged at baseline `main`; its body still has stale Draft/pending wording. This task changes only the active pointer for the new governance slice; Auth closeout, old task archive and PR #62 metadata remain separately scoped.
- Issue #63 is open with P0, blocked, security-review and owner-approval labels. Its acceptance includes independent evidence review and a separate owner go/no-go; neither this PR nor tracking can close it.
- Main Protection `27218050` is active: strict required App-owned `Commit attribution guard` (`5032971`), one approval, stale approval dismissal, thread resolution and empty bypass actors. This task does not change settings, guard code or workflows.
- GitHub connector supports repository/Issue/PR operations but no Projects capability. Authenticated `gh` identifies `im-tnyx`; initial Project GraphQL query returns `INSUFFICIENT_SCOPES` without `read:project`. Project schema, views, items and workflow settings remain unverified. No write probe or duplicate item created.
- Owner replied that they will make Project access available. This is not evidence that authentication has already changed; re-query before any dependent write.

## Tool and compatibility evidence

- GitHub connector: repository/default branch/permission, open PR search, Issue #63 and PR #62 metadata.
- `git`: root, HEAD, branch/status, complete non-ignored untracked listing, stash/worktree/branch inventory, baseline diff and live `ls-remote`.
- `gh api`: account identity, Project access query and Main Protection readback. Initial sandbox DNS failure was retried with authorized network access; subsequent Project error is an authentication-scope limitation, not a security test failure.
- `local-dev-tooling` skill read for the shared CLI fallback; protected tooling state not opened. `ship` skill inspected, but its required pre-landing checklist is absent in the installed package; full skill execution is unavailable. Repository-native review/PR governance is used; no unrelated tool setup, upgrades, changelog/version bump or skill-state writes.
- Official provider instruction/API docs inspected. Codex received `AGENTS.md` in this session; this does not prove another host's loader. The initial Claude adapter imported `AGENTS.md`; the later Autofix makes `CLAUDE.md` inert. Current Claude procedure explicitly loads trusted `AGENTS.md` plus the applicable Project guide from a protected base or independently reviewed commit and verifies the loaded source. Cursor/Copilot retain existing entry points and contract references. Claude/Cursor/Copilot runtime instruction loading and automatic Project synchronization have not been executed. The Cursor docs URL redirected; installed-product behavior requires a separate in-product check.
- No new `.github/workflows/project-sync.yml`: plan only, pending least-privilege personal Project identity, safe built-in audit, synthetic acceptance and separate owner approval.

## Project reconciliation receipt

Initial attempt at 2026-12-02T04:55:29Z was `PROJECT_SYNC_PENDING` because the Project query lacked scope. The owner subsequently completed CLI authentication. A new API audit confirmed `im-tnyx`, private/open Project #6 and `viewerCanUpdate=true`. Explicit `ARCHIVED` plus `NOT_ARCHIVED` enumeration found 29 items, zero archived items, no duplicate content IDs/task identifiers, ten views and the existing eight single-select governance fields. PR #64 was already present from existing auto-add; it was reused.

### Verified metadata reconciliation

At **2026-12-02T05:09:44Z**, 41 field changes plus five private governance descriptions were verified by readback; all 29 items were retained. No item, Issue or PR was created/closed by reconciliation and no item was newly promoted to Done.

| Item | Before | Verified result |
|---|---|---|
| SEC-05 / SEC-06 | Backlog; missing seven governance fields and descriptions | Blocked / P0 / Security / Phase 1.2 / Local / Critical / Approval Pending / Evidence Pending; objective, criteria, blockers and next action added |
| EVID-02 | Backlog; missing fields/description | Planning / P0 / Security / Phase 1.2 / Auth-Temp / High / Approval Pending / Evidence Pending; private custody planning criteria added |
| DOC-02 | Backlog; missing fields/description | Planning / P1 / Docs / Phase 0 / Local / Medium / Approval Pending / Evidence Pending; read-only comparison criteria, no cleanup authorization |
| DOC-01 | Planning with existing description; Environment blank | Planning retained, Local filled; existing text preserved and scoped PR #64 reference appended |
| PR #64 | Backlog with blank governance fields | Blocked / P1 / Docs / Phase 0 / Local / Medium / Approval Pending / Evidence Offline Verified; required guard/formal review remain pending |
| PR #62 | Verification with existing complete fields | Unchanged; merged code does not establish installer acceptance |
| Issue #63 | OPEN / Blocked | Unchanged; P0/Critical, Approval/Evidence Pending |
| EVID-01 | Historical Done / Offline Verified | Unchanged; private provenance/digest/acceptance-reference metadata exists; underlying evidence was not opened or newly accepted |

The nine live Status options include the actual label **In Review**, plus Ready and Awaiting Owner Approval. Guides now use those names; schema was not changed. Approval/Evidence are classifications, so exact references belong in the linked task/PR/private description rather than invented text-field values.

### Workflow reconciliation

Authenticated Chrome UI and GraphQL verified Auto-add ON, sub-issue auto-add ON, Item added ON → Backlog, Auto-close OFF, issue-status sync OFF, Auto-archive unconfigured/OFF, Item closed OFF and PR linked OFF. Auto-add was verified scoped to this repository; private filter details are omitted. Other review/reopen workflows are not configured/enabled.

The existing **Pull request merged → Verification** rule was ON and unconditional; editing exposed no Blocked-preservation condition. It was disabled under the owner's explicit requirement that automation not overwrite security blockers. UI and API readback confirm OFF; enabled count is now three rather than four. Manual post-merge reconciliation must set Verification or retain Blocked. No synthetic merge/closure event was executed; this is configuration evidence, not an end-to-end event test.

### Recovery and private evidence limits

- An initial automatic approval review rejected the write plan as audit-only. The original user-authored attachment's explicit Phase D targets and instruction to complete existing descriptions/custom fields were re-read (lines 156–171); the same bounded action was then accepted. No alternate identity, permission bypass or indirect execution was used.
- The first large request returned GitHub HTTP 502. Readback identified 21 applied operations; only the remaining 25 were retried in batches of at most six. Final field/body comparisons verified **46/46**. No timeout was treated as proof of failure or success.
- EVID-01's raw private body, operational locators, digest values and underlying evidence were not copied to the public repo/PR. Metadata presence is not artifact integrity or renewed owner acceptance. The historical Done state was retained rather than silently reaccepted; any required private confirmation remains owner-controlled and outside this task's evidence-access prohibition.
- SEC-05/06 security remediation, DOC-02 patch equivalence and DOC-01 Auth closeout are tracked future work, not implementation completed by these metadata edits.

## Changed files

`AGENTS.md`, `CLAUDE.md`, `.github/PROJECTS.md`, `.github/POST-MERGE-SYNC.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/copilot-instructions.md`, `.ai/current.md`, `.ai/core/workflow-rules.md`, `.ai/tasks/README.md`, `.ai/tasks/TEMPLATE.md`, this task record, `docs/00-INDEX.md`, `docs/11-PR-REVIEW-WORKFLOW.md`, `docs/12-POST-MERGE-PLAYBOOK.md`, `docs/15-DEFINITION-OF-DONE.md`.

## Validation and review

- Changed-file relative links/fences: 15 files, 217 relative links, balanced fences PASS. Sensitive-pattern scan: 15 files, no findings. PR template non-closing-reference check PASS. `git diff --check` PASS after removing three new trailing-space lines. Rendered GitHub preview not checked locally; no new Mermaid diagram added.
- Existing unchanged repository fixtures: `bash scripts/check_guard_integrity_test.sh` **14/14 PASS**; `bash scripts/check_commit_attribution_test.sh` **142/142 PASS**. Initial Git Bash starts failed under sandbox MSYS permissions; normal-permission reruns passed.
- Actual committed range attribution check from baseline through `0233b342612b99de505222113987c988c02d0bbb`: PASS, human identity and no prohibited attribution. No-approval integrity check for PR #64: **BLOCKED (exit 1)** on the two expected protected paths, `AGENTS.md` and `.github/PULL_REQUEST_TEMPLATE.md`; no override attempted.
- Runtime/device/Auth tests: not applicable to this documentation-only diff; no live probes executed.
- Independent review: `/root/governance_review` read-only assessment of baseline HEAD plus the 15-file working diff, PASS; no blocking policy findings. The reviewer confirmed whitespace/template-copy-link fixes and the protected-file exact-HEAD approval boundary. Final policy scope SHA-256 `32d3cfcc5612e7a956a07cd3f7502b5600158232dee9b9f7aa2d3cb61791d315`. This is recorded agent feedback in the current chat, not a formal GitHub APPROVED review or hosted-configuration verification. Later substantive changes require re-review; subsequent validation/delivery receipts do not change policy.
- Owner merge approval: not granted. Required checks and independent review remain separate gates.
- Live review refresh: `im-tio` formally [APPROVED prior exact HEAD db08ed42bd6ecf6c36ad56751588b8966f28219b](https://github.com/im-tnyx/Tio-Workspace/pull/64#pullrequestreview-6145064004). No inline threads were open. This authenticated schema/workflow reconciliation materially updates the reviewed docs and requires a new reviewed-HEAD receipt after publication; do not carry prior approval forward. Copilot's two COMMENTED submissions report quota exhaustion, not completed technical review.
- Authenticated follow-up validation: full 15-file PR scope remains Markdown-only; 216 relative file links, balanced fences, sensitive-pattern/machine-tool-path scan and `git diff --check` PASS. Runtime/fixture source did not change, so the previously passed 142/142 and 14/14 fixture suites were not repeated for this documentation receipt.
- Follow-up independent assessment: `/root/governance_review` PASS on the four-file reconciliation diff from `db08ed42bd6ecf6c36ad56751588b8966f28219b`; no consequential findings. Reviewed scope SHA-256 `a348cfa8cb2d2c6e78a5c74ef532830b146bd5dfde0510291a4273803a681427`. The reviewer checked documentary consistency/links, not independent API/UI or private artifacts. New GitHub approval and protected-file exact-HEAD approval remain separate gates.

## Delivery and hosted check receipt

- Branch `docs/github-project-governance` published; [PR #64](https://github.com/im-tnyx/Tio-Workspace/pull/64) is OPEN / DRAFT. `im-tio` review requested through GitHub and read back; no formal approval claimed.
- At inspected head `0233b342612b99de505222113987c988c02d0bbb`, [required App-owned guard](https://github.com/im-tnyx/Tio-Workspace/runs/143228584744) failed because protected-path exact-HEAD approval is absent. Local no-approval reproduction identifies the same protected files. This is a controlled authorization blocker, not an attribution violation or application vulnerability.
- On that head, hosted attribution fixture check and PostgreSQL parity succeeded; CodeQL/advanced-security analysis was still queued/running at inspection. These supplemental outcomes do not satisfy the required guard or formal review. Refresh after later pushes; these are historical receipts, not claims about a new HEAD.
- Owner/admin may independently review the final PR/HEAD and use the existing trusted integrity-approval mechanism. The agent must not set it. Any later push invalidates exact-HEAD approval. Main Protection and all guard/workflow files remain unchanged.

## Handoff

Next authorized action after publishing this receipt: request `im-tio` review of the new exact HEAD and obtain owner/admin final-HEAD integrity approval through the existing trusted mechanism. Re-read the existing Project item before handoff and preserve Blocked until prerequisites are resolved. Project metadata synchronization is verified; overall delivery remains REVIEW with private-provenance acceptance limitations. Merge requires separate owner authorization; no Auth readiness, installer acceptance or deployment is inferred.

## PR #64 privacy remediation — 2026-12-02

- The latest [Advanced Security finding](https://github.com/im-tnyx/Tio-Workspace/pull/64#discussion_r4765073630) correctly identified a raw private item identifier in the public task row. The row now uses the sanitized alias **PR #64 tracking item** and the approved Project #6 landing page, preserving existing-item reuse without exposing its API identity.
- Root cause: task/PR/post-merge templates requested item IDs or deep links without distinguishing transient API inputs from public receipts. The contract, canonical guide, templates, workflow summary and applicable review/post-merge guides now require sanitized aliases/permitted public references and exclude raw private identifiers, private deep links, sensitive metadata and operational details. IDs must not be encoded/hashed into public aliases.
- The complete 15-file Markdown scope is being audited, including examples and receipt text. Private view/filter/schema snapshots were reduced to verification summaries; production-target references in the current pointer were sanitized without changing Auth scope/status. Public ruleset/App identities and public commit/review references remain permitted evidence.
- The first privacy correction moved tool-routing detail, bootstrap diagram and the validation matrix into the guide. Human P1 review correctly identified that delegating normative validation to an unprotected guide weakened its integrity boundary. The follow-up restores the exact normative matrix to protected `AGENTS.md`, compacts the root review protocol, and leaves only supporting routing/bootstrap detail in the guide. Active App-owned enforcement remains distinct from outstanding adversarial verification; no protection or workflow setting changed.
- Latest-tree removal does **not** erase the identifier's earlier occurrence in published Git history or existing review text/copies. The commits containing that identifier were not rewritten. A later, separately owner-authorized metadata-only rewrite of the Autofix commit is recorded below; it does not erase the identifier history. No other published-history rewrite or purge is authorized.
- Baseline verified before correction: 29 existing Project items, three enabled workflows, PR #64 Blocked and Issue #63 OPEN/Blocked. Preserve them through handoff; no new PR/item or runtime/Auth/Supabase/privileged-automation work is authorized.
- Correction validation: all 15 current-tree Markdown files audited; 227 relative links and 14 relative anchors resolve, code fences balance, private-ID/deep-URL and sensitive-pattern checks pass, including eight matcher controls. The semantic audit retains only approved aliases/public references/policy vocabulary and summaries; logical reviewer task names are not filesystem evidence locators. `git diff --check` passes. These checks describe the corrected tree, not historical erasure or exhaustive secret detection.
- `AGENTS.md` first measured 28,350 bytes after compaction; that intermediate measurement is superseded by the protected-matrix follow-up: **28,667 bytes**, 4,101 below the default 32 KiB limit. The exact normative matrix was restored from the pre-compaction protected source. Supporting routing/diagram content is preserved with its relocated Design link adjusted. This measures file headroom, not an end-to-end loader test or configured-limit change.
- Independent complete committed-diff review, final-range attribution and hosted check readback remain pending at this receipt's creation. The final full commit SHA, actual hosted checks, substantive thread reply/resolution and new exact-HEAD `im-tio` review request will be recorded on the existing PR after verification; no self-authored future SHA or passing scan is invented here.


## Human review and bounded Autofix attribution follow-up

- [P1 protected-validation finding](https://github.com/im-tnyx/Tio-Workspace/pull/64#discussion_r4765197781): accepted. The normative minimum validation matrix is back in protected root Section 11; the guide now only references it and cannot waive it. No guard-source change or implied protection of the guide.
- [P2 Claude continuity finding](https://github.com/im-tnyx/Tio-Workspace/pull/64#discussion_r4765199623): accepted. The guide and this receipt now describe the actual inert `CLAUDE.md` and explicit loading/verification of trusted root instructions plus applicable Project guidance. Loader enforcement/testing is not claimed.
- An externally added GitHub Autofix removed the import but included prohibited attribution. The owner explicitly authorized rewriting **only** commit `7b1e4c54b49a3db65b1f9ea51f5c76510692a5ad`, preserving its code tree and parent. Replacement `76d84b7023d0f11c5927f81eed6024ae75adbb07` has author/committer `im-tnyx`, no AI trailer, the identical tree and the identical parent `36878d335e56d70376237290a33e6954792e204d`. Earlier commits were preserved.
- Publication must use an exact lease against the authorized old remote HEAD; any new writer invalidates that operation and requires reconciliation. The new documentation fixes are an ordinary descendant commit, not a rewrite of another published commit. All new commits use only the owner's attribution.
- Follow-up validation: complete current 15-file Markdown scope, 225 relative file links, 13 anchors, code fences, privacy/sensitive-pattern scan and `git diff --check` PASS. The normative root matrix exactly matches its pre-compaction protected source. Older 227-link/14-anchor and 28,350-byte measurements above describe the prior correction, not the final tree.
- Final committed-diff re-review, exact-HEAD attribution/check readback and verified substantive responses are recorded on PR #64 after this receipt. Older review/scan passes do not cover the new HEAD. Keep PR #64 Blocked and Issue #63 OPEN/Blocked; no trusted approval variable, merge, Auth/Supabase/probe or privileged automation is authorized.
