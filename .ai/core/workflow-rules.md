# 🔀 Agent workflow and handoff summary

> Short on-demand context. [`AGENTS.md`](../../AGENTS.md) remains the complete operating contract; this file is **not** a second authority.

## Start / resume
1. Read [root AGENTS.md](../../AGENTS.md) and [current pointer](../current.md).
2. Verify live GitHub, branch, PR and issue; read one approved task brief if active.
3. Load only relevant [core summaries](README.md) and canonical documents.
4. Select specialized skills/tools by actual task: read installed skill instructions, never assume connection or wrong-project tools.
5. Verify approved scope, owner and remaining privacy/security constraints.
6. Discover the existing [Project #6](../../.github/PROJECTS.md) item and actual fields/options; verify access and record a sanitized alias, permitted public Issue/PR links and sync summary. Private IDs are transient API inputs only; read-only reviews report differences without writes.

## Single owner and reviewers
- One active primary objective and one **Implementation owner** per slice.
- Independent reviewers may inspect but not silently overwrite an owner's files.
- Default PR quality gate: request **one recorded** owner, separate-agent, GitHub Copilot or Codex review. Record reviewer, assessed SHA, finding severity and verdict; no self-review-only pass. See [review guide](../../.github/REVIEW_GUIDE.md).
- Bot or AI `COMMENT` feedback is not a formal GitHub approval. Resolve blocking inline comments and re-request review after significant fixes; owner still approves merges.
- If review is unavailable, keep `REVIEW_PENDING` or record scope-specific owner-authorized deferral with risks; never claim passing review.
- On handoff record `Implementation owner`, `Previous agent`, `Last commit agent` and observed SHA in the [task template](../tasks/TEMPLATE.md); never invent GitHub approval or add fake `Co-authored-by` metadata.
- Reconcile conflicting agent assignments and stale branches against actual GitHub state before writing.

## Approval and execution gates
- **Phase 1.1 Expo mock shell is merged** in PR #11. This authorization covered only the nonfunctional UI shell and static tooling; **new implementation slices** (including live Auth/OTP, encrypted workout data, Supabase schema and deployment) require separate written owner approval. Documentation review can proceed within an authorized bounded scope.
- An issue, planning document, task or PR is not permission to implement.
- Routine subtasks of an approved scope may proceed without repeating the same decision; scope expansions, privacy/security changes and merge/deployment need explicit approvals.
- Workflow: Discovery → Exploration → Skills/architecture plan → Bounded work → Proportional validation → PR/review → Owner-authorized merge → Verified handoff.
- Never weaken required checks or mistake scanner outages for a security pass.
- Merging a docs PR does not approve proposed product decisions.
- Synchronize the Project at verified execution, blocker and review transitions. Preserve Blocked security gates, owner-controlled Priority/Risk/Approval and private Evidence boundaries; check readback rather than assume success.
- Unavailable access/schema or failed readback means `PROJECT_SYNC_PENDING`: record attempted time, pending fields, blocker and next authorized reconciliation. Safe scoped work can proceed, but do not claim remote sync or task completion.

## Task records and post-merge
- Use [task guide](../tasks/README.md) and [template](../tasks/TEMPLATE.md).
- Keep context short and evidence-based; no transcripts, copied specs, secrets or raw command dumps.
- Apply [public receipt sanitization](../../.github/PROJECTS.md#public-receipt-sanitization): no raw private Project identifiers, item/deep URLs, bodies, evidence locators or operational details in public files/PR descriptions/comments. Use aliases and permitted references; do not encode/hash IDs as a substitute. Scan all changed receipts before commit/publication and preserve historical-exposure limitations.
- Record exact checks performed, skipped validation, independent/self/automated review status and one next action.
- Before handoff reconcile actual Project Status, Priority, Area, Phase, Environment, Risk, Approval and Evidence with the task/Issue/PR. Record the last successful sync separately from a failed attempt. Prevent duplicates through complete active/archived discovery.
- After a verified merge, follow the [safe local Git sync guide](../../.github/POST-MERGE-SYNC.md) to refresh a **clean** `main` with `--ff-only`; never overwrite local work, force-delete PR branches or treat a squash PR head as the merge commit.
- After verified merge and post-merge checks, archive completed task and clear current pointer through an authorized tracked change.
- After merge, reconcile the PR as Verification (or Blocked), separately from parent Issue acceptance. Keep Issue #63 open/Blocked while readiness is incomplete; use `Refs #63`. Archive only after actual acceptance and required Project readback, never merely from merged code.

**Canonical:** [Agent contract](../../AGENTS.md) · [PR workflow](../../docs/11-PR-REVIEW-WORKFLOW.md) · [Post-merge playbook](../../docs/12-POST-MERGE-PLAYBOOK.md) · [Post-merge Git sync](../../.github/POST-MERGE-SYNC.md)
