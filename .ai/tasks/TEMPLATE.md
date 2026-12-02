# [Task title]

> **Template only.** Copy to `.ai/tasks/<scope>/local-YYYYMMDD-short-slug.md` after the bounded task is approved. This file does not authorize implementation, deployment or merge.

| Field | Value |
|---|---|
| Status | In Progress / Blocked / Ready for Review / Complete |
| Objective | One concrete, measurable outcome |
| Implementation owner | Agent/human with permission to edit this slice |
| Previous agent | None / previous authorized owner |
| Last commit agent | None / agent role + inspected commit SHA |
| Tracking / approval | Issue or PR link **and separate owner authorization reference** |
| Project item | Sanitized alias linked to permitted public Issue/PR and approved Project landing page; never raw private IDs or item/deep URLs |
| Linked Issue / PR | Accurate canonical URLs; use non-closing Refs for gated Issues |
| Project Status / prior stage | Verified option / stage before a blocker; do not infer from merge |
| Priority / Area / Phase / Environment | Verified field values and approved scope |
| Risk / blockers | Verified risk, unresolved dependencies and acceptance gates |
| Approval reference | Separate written owner decision, scope and reviewed SHA where applicable |
| Evidence reference | Sanitized receipt/check/review links; private evidence stays private |
| Last successful Project sync | ISO 8601 timestamp with timezone, actor and readback; never a failed attempt |
| Latest sync attempt / result | Timestamp; SYNCED / PROJECT_SYNC_PENDING / NOT_APPLICABLE_READ_ONLY |
| Pending reconciliation / next authorized action | Field names/operation, sanitized blocker, responsible owner and permitted recovery; no raw API identifiers or operational locators |
| Branch | Verify current branch from actual repository |
| Base SHA / inspected HEAD | Record evidence at inspection time, not permanent current state |
| Platform and file scope | Docs / shared / iOS / Android / Auth / workouts etc. |
| Created / updated | YYYY-MM-DD |

## Required context (read on demand)
- [ ] [`AGENTS.md`](../../AGENTS.md) read and applicable constraints identified
- [ ] [Current pointer](../current.md) reconciled
- [ ] Relevant [core summary](../core/README.md) and [canonical spec](../../docs/00-INDEX.md) linked
- [ ] Live issue/PR, branch, ownership, approvals verified

## Approved scope / non-goals
- In scope: list bounded paths, features and acceptance criteria.
- Out of scope: explicitly name changes that must not be included.
- Approval source: link to the specific written owner permission.

## Selected skills and tools
- Task-to-skill mapping: skill/tool name and reason selected.
- Instructions read: exact skill or official docs path/URL (when applicable).
- Unavailable capabilities: what could not be used and why.

## Durable decisions
Record decisions actually made with approval/source links. Proposed architecture is not approval.

## Public receipt boundary

Raw private Project/item/field/view/workflow/draft IDs may be used transiently for authorized API operations; never persist them in public files, PR descriptions, comments or receipts. Use aliases such as PR #64 tracking item, permitted public Issue/PR links, approved Project landing-page references and minimal verification summaries. Do not publish private item/deep URLs, bodies, evidence locators, operational details, or encoded/hashed identifiers. Follow [Project sanitization](../../.github/PROJECTS.md#public-receipt-sanitization).

## Progress
- [ ] Next verifiable unit of work.

## Changed files
List exact repository paths; avoid pasted diffs or chat transcripts.

## PR review evidence and findings

- Review requested from: Owner / independent agent / GitHub Copilot / Codex / other (record actual choice).
- Reviewer identity and review URL: `<user-or-tool + link>`.
- Inspected commit SHA / diff scope: `<verified SHA or paths>`.
- Review status: `REVIEW_PENDING / REVIEW_COMPLETE / OWNER_DEFERRED_REVIEW`.
- Review result: `PASS / CHANGES_REQUESTED / INCONCLUSIVE` (do **not** infer GitHub approval).
- Review type: formal GitHub `APPROVED` / GitHub `COMMENT` / independent assessment / owner manual note.
- Blocking findings and inline threads: `<links, dispositions, fix SHAs, re-review status>`.
- Owner review deferral (only if applicable): `<authorization, accepted risks, follow-up checkpoint>`.
- Merge approval: `<separate owner authorization or not granted>`.

## Validation evidence
- Checks run: command/tool, observed target commit and result.
- Not run / unavailable / not applicable: state which and why.
- Required CI vs supplemental checks: verify current repository ruleset if applicable.
- Security findings vs scanner/infrastructure errors: distinguish them.
- Review type: Independent / Self-review / Automated non-binding.
- Open findings, residual risks and owner review status.

## Handoff
**Next owner:**  
**Next authorized action:**  
**Post-merge synchronization/archive needed:** Yes / No

Before handoff follow [Project operations](../../.github/PROJECTS.md): compare actual item fields with current task/Issue/PR, preserve security blockers, verify readback and record the result. A merged PR enters Verification or Blocked; it does not prove acceptance. No Complete/archive with required sync pending. Read-only reviewers must not modify tracking.

[← Task guide](README.md) · [Root agent contract](../../AGENTS.md)
