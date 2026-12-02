## 🎯 Purpose
<!-- What problem does this change solve? Link issue/ADR. -->

Refs #
<!-- Use non-closing references while acceptance gates remain pending. Issue #63 must stay open/Blocked until its separate readiness acceptance; never close it through merge keywords or Project status changes. -->
Related ADR:

## 📦 Scope
- [ ] Phase 0 — documentation only
- [ ] Approved implementation phase (include decision/approval reference)
- [ ] Fix / correction

### Changes
<!-- Summary of relevant files and why each changed. -->

## 🏗 Architecture & privacy impact
| Question | Answer |
|---|---|
| Does this modify the local-first guarantee? | No / Yes — explain |
| Does any workout data leave the device? | No / Yes — explain |
| Does this affect auth/session persistence? | No / Yes — explain |
| Does this affect backup/sync consent? | No / Yes — explain |
| Are new secrets/permissions/native modules involved? | No / Yes — explain |

## 🧪 Verification
<!-- List exact commands, manual checks, devices/results. Use "Not run" if not run. -->
- [ ] Markdown links and rendered Mermaid checked where relevant
- [ ] Scope/changed-files reviewed
- [ ] Security-sensitive data not included
- [ ] Acceptance criteria linked and checked (when applicable)

**Evidence / results:**

## ✍️ Commit attribution
- [ ] Every new commit inspected for prohibited AI `Co-Authored-By` / equivalent self-credit; legitimate human attribution preserved
- [ ] Final squash/merge message will be inspected by owner; see [attribution guard](../docs/26-COMMIT-ATTRIBUTION-GUARD.md)

## ⚠️ Risks, rollback & limitations
<!-- What could go wrong? How to revert or recover? -->

## 📸 UI evidence (if applicable)
<!-- Only add real screenshots, accessibility evidence or design references. Do not fabricate. -->

## 👀 Review evidence — required before merge
<!-- Request a review by an eligible Codex/Copilot bot, separate AI agent, or repository owner. Keep formal approval distinct from comments. -->
- [ ] At least one reviewer was **requested** (or explicitly explain unavailable / owner-authorized deferral)
- [ ] Review feedback recorded with URL, reviewer identity and inspected head SHA/scope
- [ ] Blocking inline findings fixed or explicitly dispositioned; re-review requested after substantial fixes
- [ ] No claim that bot `COMMENT` equals formal GitHub `APPROVED`
- [ ] Current branch protection / required checks verified if available
- [ ] **Owner approval to merge this PR** obtained separately

**Reviewer / tool:**  
**Review link / reviewed SHA:**  
**Verdict:** `REVIEW_PENDING / PASS / CHANGES_REQUESTED / INCONCLUSIVE`  
**Blocking threads / fixes / follow-up:**  

See [review guide](REVIEW_GUIDE.md) and [PR review workflow](../docs/11-PR-REVIEW-WORKFLOW.md).

## ✅ Reviewer checklist
- [ ] Requirements and ADR updated if necessary
- [ ] Documentation hub/README updated for new documents
- [ ] No misleading implementation/release claims
- [ ] Owner approval obtained for phase changes or privacy-sensitive work
- [ ] Required checks pass if CI is configured

## 🔁 Post-merge
<!-- Follow docs/12-POST-MERGE-PLAYBOOK.md only after the PR is merged. -->
- [ ] Verify rendered files on main
- [ ] Update issue/roadmap/changelog as appropriate
- [ ] Record follow-up work

## Project synchronization and acceptance

Follow [Project operations](PROJECTS.md). Tracking does not grant merge, deployment or security acceptance.

- [ ] Existing active/archived Project item discovered without duplicates; sanitized alias plus permitted public Issue/PR and approved Project landing-page reference recorded
- [ ] Status, Priority, Area, Phase, Environment, Risk, Approval and Evidence compared with actual task/Issue/PR
- [ ] Pre-handoff synchronization read back with actor/timestamp, or `PROJECT_SYNC_PENDING` with exact blocker/recovery recorded
- [ ] Gated Issues use non-closing references; Issue #63 remains open/Blocked while readiness is incomplete
- [ ] Merge leads to Verification or Blocked; Done requires applicable acceptance, review, validation and separate owner decisions
- [ ] Post-merge Project reconciliation assigned; private evidence remains private
- [ ] Public diff and PR body contain no raw private Project identifiers, item/deep URLs, private bodies, evidence locators or operational details; API identifiers used only transiently, never encoded/hashed as aliases

**Sanitized Project alias / last successful sync:**

**Latest attempt / sync result / pending fields:**

**Acceptance blockers / next authorized action:**

> Planning-only: opening or merging this PR must **not** automatically trigger Expo development or infrastructure changes.
