# GitHub Project governance and multi-agent setup

| Field | Value |
|---|---|
| Status | Ready for Review; overall PARTIAL with PROJECT_SYNC_PENDING and protected-file guard approval pending |
| Objective | Establish one canonical Project tracking procedure integrated with existing approval, review and task lifecycle gates |
| Implementation owner | Codex root, authorized documentation/Project governance slice only |
| Previous agent | None for this slice; no transfer of Auth implementation ownership |
| Last commit agent | Codex root; `0233b342612b99de505222113987c988c02d0bbb` verified before this delivery-receipt update; final HEAD is recorded on the PR |
| Tracking / approval | Owner's 2026-12-02 pasted “GitHub Project Governance & Multi-Agent Setup” request in the current chat; documentation changes, focused branch/PR and bounded Project reconciliation authorized |
| Project item | Discovery pending; do not create an item until complete existing/archived inventory |
| Linked Issue / PR | [Draft PR #64](https://github.com/im-tnyx/Tio-Workspace/pull/64); Refs [Issue #63](https://github.com/im-tnyx/Tio-Workspace/issues/63), a separate security gate that remains open/Blocked |
| Project Status / prior stage | UNVERIFIED; intended governance execution stage In Progress |
| Priority / Area / Phase / Environment | Live values UNVERIFIED; scope is documentation/governance, no production environment changes |
| Risk / blockers | Project API initially lacks required scope; protected AGENTS/PR-template changes need owner/admin exact-PR-and-HEAD guard approval; formal review and owner merge authorization pending |
| Approval reference | Current written owner request, Phases A–F; privileged automation and credentials expressly excluded |
| Evidence reference | Sanitized audit below; source links in [Project guide](../../../.github/PROJECTS.md) |
| Last successful Project sync | None verified |
| Latest sync attempt / result | 2026-12-02T04:55:29Z; PROJECT_SYNC_PENDING — read-only capability retry still denied INSUFFICIENT_SCOPES; no mutation attempted |
| Pending reconciliation / next authorized action | Re-query after owner supplies access; enumerate fields/views/items/workflows, then minimal authorized updates and readback |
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
- Official provider instruction/API docs inspected. Codex received `AGENTS.md` in this session; this does not prove another host's loader. Claude gets only `@AGENTS.md` in `CLAUDE.md`; Cursor/Copilot retain existing entry points and contract references. Claude/Cursor/Copilot runtime instruction loading and automatic Project synchronization have not been executed. The Cursor docs URL redirected; installed-product behavior requires a separate in-product check.
- No new `.github/workflows/project-sync.yml`: plan only, pending least-privilege personal Project identity, safe built-in audit, synthetic acceptance and separate owner approval.

## Project reconciliation receipt

Initial and latest observed before/after: **UNVERIFIED → no writes by this task**, `PROJECT_SYNC_PENDING`. At 2026-12-02T04:55:29Z the Project query still lacks `read:project`. No live field values, workflow toggles, duplicate inventory or Project mutation are claimed. Record actual fields, item IDs, workflow settings and readback here if access becomes available. Requested targets are in [the canonical queue](../../../.github/PROJECTS.md#reconciliation-queue); private EVID-01 provenance must remain inside the owner-controlled boundary. PR creation may trigger pre-existing auto-add behavior, which cannot be confirmed without access; rediscover before any item creation.

## Changed files

`AGENTS.md`, `CLAUDE.md`, `.github/PROJECTS.md`, `.github/POST-MERGE-SYNC.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/copilot-instructions.md`, `.ai/current.md`, `.ai/core/workflow-rules.md`, `.ai/tasks/README.md`, `.ai/tasks/TEMPLATE.md`, this task record, `docs/00-INDEX.md`, `docs/11-PR-REVIEW-WORKFLOW.md`, `docs/12-POST-MERGE-PLAYBOOK.md`, `docs/15-DEFINITION-OF-DONE.md`.

## Validation and review

- Changed-file relative links/fences: 15 files, 217 relative links, balanced fences PASS. Sensitive-pattern scan: 15 files, no findings. PR template non-closing-reference check PASS. `git diff --check` PASS after removing three new trailing-space lines. Rendered GitHub preview not checked locally; no new Mermaid diagram added.
- Existing unchanged repository fixtures: `bash scripts/check_guard_integrity_test.sh` **14/14 PASS**; `bash scripts/check_commit_attribution_test.sh` **142/142 PASS**. Initial Git Bash starts failed under sandbox MSYS permissions; normal-permission reruns passed.
- Actual committed range attribution check from baseline through `0233b342612b99de505222113987c988c02d0bbb`: PASS, human identity and no prohibited attribution. No-approval integrity check for PR #64: **BLOCKED (exit 1)** on the two expected protected paths, `AGENTS.md` and `.github/PULL_REQUEST_TEMPLATE.md`; no override attempted.
- Runtime/device/Auth tests: not applicable to this documentation-only diff; no live probes executed.
- Independent review: `/root/governance_review` read-only assessment of baseline HEAD plus the 15-file working diff, PASS; no blocking policy findings. The reviewer confirmed whitespace/template-copy-link fixes and the protected-file exact-HEAD approval boundary. Final policy scope SHA-256 `32d3cfcc5612e7a956a07cd3f7502b5600158232dee9b9f7aa2d3cb61791d315`. This is recorded agent feedback in the current chat, not a formal GitHub APPROVED review or hosted-configuration verification. Later substantive changes require re-review; subsequent validation/delivery receipts do not change policy.
- Owner merge approval: not granted. Required checks and independent review remain separate gates.

## Delivery and hosted check receipt

- Branch `docs/github-project-governance` published; [PR #64](https://github.com/im-tnyx/Tio-Workspace/pull/64) is OPEN / DRAFT. `im-tio` review requested through GitHub and read back; no formal approval claimed.
- At inspected head `0233b342612b99de505222113987c988c02d0bbb`, [required App-owned guard](https://github.com/im-tnyx/Tio-Workspace/runs/143228584744) failed because protected-path exact-HEAD approval is absent. Local no-approval reproduction identifies the same protected files. This is a controlled authorization blocker, not an attribution violation or application vulnerability.
- On that head, hosted attribution fixture check and PostgreSQL parity succeeded; CodeQL/advanced-security analysis was still queued/running at inspection. These supplemental outcomes do not satisfy the required guard or formal review. Refresh after later pushes; these are historical receipts, not claims about a new HEAD.
- Owner/admin may independently review the final PR/HEAD and use the existing trusted integrity-approval mechanism. The agent must not set it. Any later push invalidates exact-HEAD approval. Main Protection and all guard/workflow files remain unchanged.

## Handoff

Next authorized action: reverify owner-provided Project access, discover existing/archived items and reconcile only evidence-backed authorized fields/workflows; retain pending private-provenance checks. Formal `im-tio` review and owner/admin final-HEAD integrity approval remain pending. Overall status remains PARTIAL while Project settings/items and sync are unverified. Merge requires separate owner authorization; no task acceptance, Auth readiness or deployment is inferred.
