# GitHub Project governance and multi-agent setup

| Field | Value |
|---|---|
| Status | Scoped Codex/manual documentation objective accepted by owner after PR #64/#65 merge and verification. Archive move is proposed in PR #66; it is effective only after that PR's separate review, authorization, merge and post-merge readback. Project items remain Verification/In Review until then. No untested capability is accepted. |
| Objective | Establish one canonical Project tracking procedure integrated with existing approval, review and task lifecycle gates |
| Implementation owner | Codex root, authorized documentation/Project governance slice only |
| Previous agent | None for this slice; no transfer of Auth implementation ownership |
| Last commit agent | Codex root; reviewed PR #65 HEAD `aa3532b2133de038f90ac047f8bd36cfd206a2a6`; owner-authorized squash merge `b3da8ef5ce75fa3925ab05d89f8c93723cb0329b` verified. PR #66 archival HEAD/merge evidence must be recorded in a sanitized GitHub receipt after review/merge. |
| Tracking / approval | Owner's 2026-12-02 scoped decision accepts Codex-focused documentation and verified manual Project operations, subject to applicable completion evidence. It authorizes preparing the archive move in existing PR #66; review, merge, post-merge checks and Project Done remain distinct gates. |
| Project item | Sanitized alias: PR #64 tracking item in [Project #6](https://github.com/users/im-tnyx/projects/6); existing item reused, no new item |
| Linked Issue / PR | Merged [PR #64](https://github.com/im-tnyx/Tio-Workspace/pull/64) and [PR #65](https://github.com/im-tnyx/Tio-Workspace/pull/65); Refs [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63), OPEN/Blocked |
| Project Status / prior stage | Verification; previously Blocked, then Awaiting Owner Approval after technical gates passed. No automatic Done transition. |
| Priority / Area / Phase / Environment | P1 / Docs / Phase 0 / Local; verified from existing PR #64 item after reconciliation |
| Risk / blockers | Medium; PR #64/#65 documentation merge/review/post-merge gates satisfied. PR #66 exact-HEAD review, separate merge authorization, post-merge verification and final Project readback pending. Claude/Cursor deferred; automation/auto-loading unverified and not represented as implemented. Separate Auth/security gates remain unresolved. |
| Approval reference | [Earlier owner scope receipt](https://github.com/im-tnyx/Tio-Workspace/pull/65#issuecomment-7337763936) and 2026-12-02 owner decision accepting Codex/manual delivery scope and requesting PR #66 archival preparation; neither decision authorizes PR #66 merge or production work. |
| Evidence reference | Evidence = Offline Verified; Approval = Approved for the documentation slice only. [Project guide](../../../.github/PROJECTS.md); no hosted security acceptance. |
| Last successful Project sync | 2026-12-02T08:02:53Z pre-archive readback: 31 items including real auto-added PR #66, zero archived, ten views and three enabled workflows; PR #64/#65 Verification/Approved/Offline Verified, PR #66 In Review/Pending/Offline Verified, Issue #63 OPEN/Blocked. Final post-merge sync belongs in a sanitized GitHub receipt. |
| Latest sync attempt / result | Prior Done attempt was rejected by automatic approval review before execution because tracked acceptance was incomplete. It was not bypassed or retried. Fresh readback confirms Verification retained; owner has now accepted the narrower Codex/manual scope, and PR #66 archive/review/merge/post-merge gates remain pending. |
| Pending reconciliation / next authorized action | Review the proposed archive move in PR #66 at its new exact HEAD, obtain formal approval and successful required CI, then separate owner merge authorization. After verified merge and post-merge checks, record its actual SHA in a sanitized GitHub receipt and reconcile PR #64/#65/#66 with fresh Project readback before any Done transition. Future automation, inactive-agent activation and Auth require separate scope/gates. |
| Branch / inspected base | `tnyx/docs-governance-archive` from main `b3da8ef5ce75fa3925ab05d89f8c93723cb0329b`; PR #65 topic deleted locally/remotely; historical branches preserved |
| Created / updated | 2026-12-02 |

## Historical scope and boundaries

In scope: required Project policy/guide, task fields and state mapping, PR/post-merge integration, minimal agent loading references, live Project audit/reconciliation and a reviewable PR. No new Auth, installer, hosted probe, migration, Supabase configuration, RLS, deployment, credential, App installation, privileged workflow, branch deletion or merge. The owner separately supplies any Project access; the agent does not change credentials/scopes.

Keep [AGENTS.md](../../../AGENTS.md) authoritative. Read [workflow rules](../../core/workflow-rules.md), [PR workflow](../../../docs/11-PR-REVIEW-WORKFLOW.md), [post-merge](../../../.github/POST-MERGE-SYNC.md), [DoD](../../../docs/15-DEFINITION-OF-DONE.md) and [documentation standards](../../../docs/13-DOCUMENTATION-STANDARDS.md).

## Historical execution receipts

The following sections preserve earlier observations and authorization boundaries at their recorded stages. The final closeout receipt below supersedes their pending-review, Draft and no-merge statements for PR #64 only. It does not reopen Auth or private-evidence acceptance.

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
- Independent review: independent read-only documentation assessment read-only assessment of baseline HEAD plus the 15-file working diff, PASS; no blocking policy findings. The reviewer confirmed whitespace/template-copy-link fixes and the protected-file exact-HEAD approval boundary. Reviewed policy scope and PASS verdict are preserved without an internal evidence digest. This is recorded agent feedback in the current chat, not a formal GitHub APPROVED review or hosted-configuration verification. Later substantive changes require re-review; subsequent validation/delivery receipts do not change policy.
- Owner merge approval: not granted. Required checks and independent review remain separate gates.
- Live review refresh: `im-tio` formally [APPROVED prior exact HEAD db08ed42bd6ecf6c36ad56751588b8966f28219b](https://github.com/im-tnyx/Tio-Workspace/pull/64#pullrequestreview-6145064004). No inline threads were open. This authenticated schema/workflow reconciliation materially updates the reviewed docs and requires a new reviewed-HEAD receipt after publication; do not carry prior approval forward. Copilot's two COMMENTED submissions report quota exhaustion, not completed technical review.
- Authenticated follow-up validation: full 15-file PR scope remains Markdown-only; 216 relative file links, balanced fences, sensitive-pattern/machine-tool-path scan and `git diff --check` PASS. Runtime/fixture source did not change, so the previously passed 142/142 and 14/14 fixture suites were not repeated for this documentation receipt.
- Follow-up independent assessment: independent read-only documentation assessment PASS on the four-file reconciliation diff from `db08ed42bd6ecf6c36ad56751588b8966f28219b`; no consequential findings. Reviewed reconciliation scope and PASS verdict are preserved without an internal evidence digest. The reviewer checked documentary consistency/links, not independent API/UI or private artifacts. New GitHub approval and protected-file exact-HEAD approval remain separate gates.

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


## Final merge and post-merge receipt - 2026-12-02

- Owner separately authorized merge and scoped local/remote topic cleanup. GitHub confirms [PR #64](https://github.com/im-tnyx/Tio-Workspace/pull/64) squash-merged at 2026-12-02T06:11:32Z, commit `3ef86e53956b9c209d7ad766019630a68ea5651f`, parent `bfff671d0b36a445bdee592a6e5b2124fd675779`. The entire merge tree equals reviewed HEAD `1fb33a1316cfccaaab4dc070a7d19bce5d307464` (`git diff --exit-code` PASS).
- `im-tio` formally [APPROVED the exact reviewed HEAD](https://github.com/im-tnyx/Tio-Workspace/pull/64#pullrequestreview-6145568249); all four review threads resolved. The required [Commit attribution guard](https://github.com/im-tnyx/Tio-Workspace/runs/143253382098) succeeded from App ID `5032971`. Main Protection remained active/strict with empty bypass actors. The code-owner rule flag is enabled, but no recognized CODEOWNERS file exists; no additional named-owner approval is claimed.
- All four merge-SHA workflows completed SUCCESS: [post-merge attribution audit](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46822719573), [PostgreSQL parity](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46822719475), [attribution fixtures](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46822719388) and [Push on main](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46822718387). No successful CI was rerun for this closeout.
- Owner confirmed removal of the temporary exact-HEAD integrity approval; its previously readable exact endpoint returned HTTP 404 afterward. The agent did not modify trusted variables or permanent controls.
- Clean local `main` and `origin/main` equal the merge SHA after fast-forward-only sync. Merge ancestry, `git show --check`, `git diff --check` and merge-tree equality PASS. Only the verified merged topic was deleted locally and remotely. Four historical local branches, private evidence and unrelated work were preserved.
- Final reviewed 15-file scope: 225 relative file links, 13 anchors, balanced fences and private-ID/deep-URL/sensitive-pattern checks PASS. Root AGENTS.md remains 28,667 bytes with the protected normative validation matrix intact. Independent complete-diff assessment PASS; formal review is separately linked above. GitHub-rendered root validation table and Project guide/Mermaid output were inspected after merge. Fresh-host acceptance is reported separately below; the earlier merged receipt did not establish it.
- Project readback: PR #64 tracking item = Verification / P1 / Docs / Phase 0 / Local / Medium / Approved / Offline Verified. Issue #63 = OPEN/Blocked, with Approval/Evidence Pending. All 29 items, ten views and three enabled workflows retained. No duplicate item or premature Done transition.
- Latest-tree sanitization does not erase the earlier identifier occurrence in Git history or existing copies/review text. No additional history rewrite or purge was performed.
- At that historical checkpoint, the owner had authorized a focused documentation follow-up PR. Acceptance was still incomplete, so the record then stayed under active tasks and the current pointer remained linked. No archival or Done transition occurred then; later owner scope decisions and the PR #66 archive proposal are recorded below.

## Governance acceptance roadmap - proposed follow-ups

| Area | Verified now | Remaining acceptance evidence / owner decision |
|---|---|---|
| Codex, Claude, Cursor, Copilot startup | Canonical root and scoped adapters/procedures present; Claude adapter inert | Fresh isolated host sessions must demonstrate trusted source loading and applicable Project guidance. Existing session receipt is insufficient. |
| Mandatory Project lifecycle | Manual discovery, deduplication, field updates and readback demonstrated | Exercise planning, execution, blocker, review, merge and acceptance transitions with explicit ownership; do not claim automatic enforcement. |
| Controlled automation | Three existing workflows enabled; unconditional merge transition disabled | Separately authorize synthetic non-production event tests; no privileged automation implementation is approved. |
| Duplicates and blockers | Complete current active/archived discovery; 29 items retained; Issue #63 preserved | Negative tests for duplicate/replayed events, archived matches, blocked merges and gated Issue closure; preserve explicit owner decisions. |
| Sync failure and recovery | Historical partial-write readback and remaining-only retry verified 46/46 | Controlled failure/replay/conflicting-write tests; compare current fields before retry and retain PROJECT_SYNC_PENDING on uncertain readback. |
| Historical local branches | Four branches inventoried and retained | Read-only patch-equivalence/unique-work reconciliation, then separate branch-specific owner disposition. |
| Commit Attribution Guard | App-owned strict required check active; exact-head owner mechanism exercised | Stale-head, spoofed-check and integrity adversarial tests remain outstanding; no exhaustive or non-bypassable claim. |
| Auth and production readiness | Canonical hosted verification remains 5/18; Issue #63 OPEN/Blocked | Immediate invalidation, atomic conditional deletion, installer/fsync and evidence-provenance/independent acceptance remain unresolved. Further LIVE BLOCKED; Production Real Auth STRICT NO-GO. No probes or infrastructure changes authorized. |

Future archival requires the applicable governance acceptance gates and verified Project reconciliation. It must not imply acceptance of separate Auth/private evidence or permission to implement automation.


## Historical pre-owner-scope governance acceptance audit - 2026-12-02

Fresh Codex assessment: FAIL for stale continuity in merged main; PASS for explicit policy reading/comprehension. This PR proposes the continuity correction only. The protected root Section 15 conditional example records PR #64 guard behavior at its dated verification, not a new unresolved merge gate; its normative protection is unchanged. Cursor review-policy wording is not proof of service enablement. Fresh-host filesystem loading and automatic tracking remain unproved.

| Check | Outcome | Evidence / limit |
|---|---|---|
| Post-merge synchronization | PASS | Clean main fast-forward-only sync; local and remote main equal merge SHA; four historical branches preserved. |
| Main Protection / temporary approval | PASS | Active strict App-owned check, empty bypass actors; trusted environment readable and exact temporary variable endpoint HTTP 404. |
| Project preservation / tracking | PASS for current manual operations | Complete active/archived query: 29 existing items, zero archived, 24 field definitions including eight governance fields, ten views, three enabled workflows. All existing item values, fields, views and workflow flags equal the prior verified snapshot. PR #64 remains Verification; Issue #63 OPEN/Blocked. |
| Codex fresh invocation | PASS for explicit source reading/comprehension; local loader UNVERIFIED | Codex CLI 0.162.1 fresh ephemeral read-only invocation explicitly read 16 public files through the GitHub connector pinned to merge SHA. It identified stale current/task receipts independently. Root/personal instructions were already supplied in conversation context, so filesystem auto-loading is not proved. Local launcher failed before commands ran; host hook attempts also failed. No Project operation or live-resource write was performed. |
| Claude fresh invocation | BLOCKED | Claude Code 2.1.207 was invoked fresh with Read/Grep/Glob only, Bash/Edit/Write denied, slash commands and external MCP disabled, and no session persistence. It returned API 400, `Credit balance is too low`, before any model tokens or file inspection. No authentication or plan change attempted. |
| Cursor fresh session | UNVERIFIED | Cursor command not available in current command discovery and no Cursor window in the native window inventory. Tracked Bugbot/security instructions are configuration evidence only; no coding session, dashboard enablement or rendered host test is claimed. |
| Copilot fresh review | BLOCKED / UNVERIFIED | Existing exact-HEAD [PR #64 review attempt](https://github.com/im-tnyx/Tio-Workspace/pull/64#pullrequestreview-6145395481) reports insufficient quota. This historical service rejection is not a completed review or a current entitlement readback. New closeout-PR review may be requested only through existing eligible integration; no quota bypass or credit purchase. |
| Task lifecycle continuity | FAIL in merged pointer; correction proposed here | Merged current pointer/task still described Draft/pending review and a deleted branch. This focused diff reconciles those claims; original historical receipts are retained. Archive is deferred until acceptance. |
| Automation / negative tests | UNVERIFIED | API flags plus native read-only UI verify the three enabled workflow configurations: sub-issue addition, repository-scoped auto-add, and issue/PR initialization to Backlog. Issue-status sync is OFF; no workflow was edited/toggled. Browser extension access was unavailable; native UI fallback succeeded. Saved disabled flags remain unchanged; unsaved/default workflow editor behavior is not an event test. No synthetic merge, closure, replay, duplicate, archived-match, concurrent-write or readback-failure event test was run against live resources. |
| Auth / production readiness | BLOCKED | Canonical context retains hosted verification 5/18, immediate invalidation and atomic conditional deletion UNVERIFIED, further LIVE BLOCKED and Production Real Auth STRICT NO-GO. No Auth, Supabase, RLS, credentials or infrastructure modified. |

### Prioritized acceptance roadmap

1. P0: preserve Issue #63 and all Auth/evidence/installer blockers; owner-controlled independent evidence acceptance remains required. No hosted probe or operational change follows from this audit.
2. P1: review this focused documentation PR; obtain exact-HEAD human approval and required checks, then separate owner merge authorization. Reconcile Project/readback at handoff; do not archive or mark Done prematurely.
3. P1: resolve fresh-host blockers through owner-managed tooling/entitlements, then repeat minimal read-only startup tests in Codex, Claude, Cursor and Copilot. Capture actual loaded source and boundary comprehension; do not copy private session output into public receipts.
4. P1: separately authorize controlled synthetic fixtures for duplicate/replayed/out-of-order events, archived matches, Blocked preservation, gated Issue closure, partial-write recovery and concurrency. Prefer isolated fixtures; any live-resource modification needs its exact owner-approved scope.
5. P1: complete outstanding attribution stale-head/spoofed-check/integrity adversarial tests through a separately approved disposable scope; preserve permanent controls and owner-only exceptions.
6. P2: inspect historical branches read-only for patch equivalence and unique work; obtain branch-specific owner disposition before deletion. No historical branch cleanup is included here.

No privileged automation, synthetic live event, new credential or product implementation was introduced. Task status is In Progress and Project Verification until applicable acceptance is verified.


## Owner-scoped PR #65 post-merge acceptance - 2026-12-02

This section supersedes the earlier pending/Draft/mandatory inactive-agent classifications only for the accepted documentation scope. Earlier failures and limits remain historical evidence. Public review evidence retains assessment classification, Git commit references, scope and verdict; internal reviewer locators/evidence digests were sanitized without erasing Git history or copies.

- Accepted scope: Codex as active primary agent, explicit trusted instruction reading/comprehension, and manual Project discovery/lifecycle/readback. [Owner decision](https://github.com/im-tnyx/Tio-Workspace/pull/65#issuecomment-7337763936) classifies Claude/Cursor DEFERRED_BY_OWNER / RUNTIME_UNVERIFIED, requiring first-use verification when activated. Existing adapters/configuration are retained. No installation, activation, credit purchase or subscription change.
- Copilot is supplemental unless an applicable gate explicitly requires it. Its quota rejection is not a completed review. Independent documentation review and [formal exact-HEAD im-tio approval](https://github.com/im-tnyx/Tio-Workspace/pull/65#pullrequestreview-6146176767) are separate verified evidence.
- Owner explicitly authorized squash merge at `aa3532b2133de038f90ac047f8bd36cfd206a2a6`. PR #65 merged at `b3da8ef5ce75fa3925ab05d89f8c93723cb0329b` on 2026-12-02T07:13:39Z. Its entire tree equals the reviewed HEAD. Main Protection stayed strict/App-owned with empty bypass actors, and [required App 5032971 guard](https://github.com/im-tnyx/Tio-Workspace/runs/143283271900) passed.
- All four actual merge-SHA workflows SUCCESS: [post-merge audit](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46830929870), [fixtures](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46830930168), [PostgreSQL parity](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46830929873), [Push on main](https://github.com/im-tnyx/Tio-Workspace/actions/runs/46830929071). No successful CI rerun requested.
- Clean main=origin/main at the merge SHA after fast-forward-only pull; ancestry, merge message and identical-tree checks PASS. Authorized PR #65 topic deletion completed normally locally and with exact lease remotely; four historical local branches retained.
- Current manual tracking evidence: all active/archived pages enumerated; each existing PR item reused; real PR #65 auto-add initialized one item to Backlog; scoped manual updates/readback and unrelated-blocker preservation verified. PR #65 entered Verification after actual merge. Final acceptance is a separate readback, not inferred from merge.
- Fresh Codex explicit public-source reading/comprehension PASS; fresh native filesystem auto-loading UNVERIFIED after launcher failure. Automatic Project synchronization and untested synthetic replay/concurrency/negative events remain UNVERIFIED. These are future capability/automation acceptance requirements, not proof of implemented automation or a reason to activate deferred agents.
- Existing workflow configuration is observed and limitations explicit. No synthetic live event or privileged automation ran. Independent read-only applicability review confirmed that advanced automation test requirements belong to its separately gated proposal; current manual documentation scope still requires truthful records, review, post-merge evidence and Project readback.
- An attempted Done transition was rejected by automatic approval review because the prior tracked task still said acceptance incomplete. That rejected mutation did not execute. This tracked reconciliation corrects scope/evidence before any renewed qualified acceptance decision; no bypass or relabeling of untested results as PASS is permitted.
- Issue #63 remains OPEN/Blocked; hosted Auth 5/18, immediate invalidation/atomic conditional deletion, installer/fsync/private provenance and guard adversarial follow-ups retain their independent unresolved gates. Production Real Auth STRICT NO-GO. No Auth, Supabase, RLS, credentials or production operation.

### Next bounded roadmap after this documentation closeout

1. P0: owner selects one independent security-evidence/installer/provenance acceptance slice; preserve Issue #63 and production NO-GO until its actual criteria pass. No live operation is authorized by this roadmap.
2. P1: separately approve remaining guard stale-head/spoof/integrity adversarial tests and any automation synthetic fixtures before claiming those capabilities.
3. P2: historical branch patch-equivalence/unique-work audit, with branch-specific approval before deletion.
4. On first authorized Claude/Cursor use: verify trusted instruction source, task/HEAD/ownership, Project access/deduplication, lifecycle/readback recovery, privacy and all owner gates; record actual outcome. Inactive agents remain deferred meanwhile.
