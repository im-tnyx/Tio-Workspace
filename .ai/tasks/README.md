# 📋 Task lifecycle

[← AI context](../README.md) · [Current pointer](../current.md) · [Template](TEMPLATE.md)

This directory stores **active or paused** bounded work only; do not preload it on every new conversation.

1. After the owner authorizes a task, create one file under `.ai/tasks/<scope>/local-YYYYMMDD-short-slug.md` (e.g. `docs`, `auth`, `workouts`, `backup`, `security`).
2. Copy [`TEMPLATE.md`](TEMPLATE.md), fill objective, scope, owner, approval source, branch, relevant canonical docs and the next action. When copying into `<scope>/`, adjust relative links for the extra directory depth and validate them from the destination file.
3. Set [`.ai/current.md`](../current.md) to **that one** task. Never point at multiple tasks.
4. Update task state when evidence or blockers materially change. PR comments can hold the long review conversation; do not duplicate it here.
5. After confirmed merge and post-merge verification, move to `.ai/archive/<year>/` and clear/update `current.md` in a tracked change. Update inbound audit-receipt links (including the Project guide) when archiving so the evidence remains reachable.

Allowed states: **In Progress · Blocked · Ready for Review · Complete**.

## GitHub Project mapping

Follow [Project operations](../../.github/PROJECTS.md); [AGENTS.md](../../AGENTS.md) remains the operating contract. Search all active/archived items by content ID/URL and task ID before creating an item. Missing discovery access means `PROJECT_SYNC_PENDING`, not permission to create a duplicate.

| Local task state / checkpoint | Project Status | Evidence requirement |
|---|---|---|
| Approved task preparing its plan (local In Progress) | Planning | Bounded objective, owner and criteria; no execution implied |
| In Progress — executing approved work | In Progress | Actual authorized work underway |
| Blocked | Blocked | Explicit unresolved dependency and prior stage |
| Ready for Review | In Review, or Blocked if prerequisites remain | Reviewable diff and recorded reviewer request; security/required-check blockers take precedence |
| Merged, acceptance pending (local In Progress or Blocked) | Verification or Blocked | Actual merge SHA; unresolved security blockers take precedence |
| Complete | Done | Applicable acceptance, review, validation, owner decision and verified Project reconciliation |

Backlog is unapproved work in the Project; it is not an implementation task. Project status does not grant approval or close an Issue. Keep Issue #63 open/Blocked until its separate security acceptance is met.

Fill the template's tracking fields and synchronize on material transitions and pre-handoff. Record `NOT_APPLICABLE_READ_ONLY` for a read-only review; no metadata writes are permitted. For access/schema/readback failure, keep safe work reviewable and record `PROJECT_SYNC_PENDING`, the attempt time, outstanding fields and next reconciliation. Do not mark Complete or archive with required sync pending.

Do not create an implementation task until the [Phase 1 readiness gate](../../docs/21-PHASE-1-READINESS.md) is explicitly approved. No private user data, credentials or raw execution logs in tasks.
