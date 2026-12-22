# Repository-variable Expo identity

| Field | Value |
|---|---|
| Status | Draft PR #67 open for review; runtime preview blocked by separate configuration gates |
| Objective | Resolve Expo owner, slug and EAS project identity from non-secret environment variables without a hardcoded fallback |
| Implementation owner | Codex root, isolated local worktree |
| Previous agent | None for this slice |
| Last commit agent | Codex root; initial implementation commit `cf9fb9778b5493229b119033caacc6bc702baa00`; later dependency-correction SHA is the linked Draft PR HEAD |
| Approval | Owner request on 2026-12-17 to use Repository Variables, explicit approval to commit/push/open a Draft PR, then approval to correct the seven Expo compatibility pins reported by PR #67 CI; merge and deployment remain unapproved |
| Branch | `tnyx/expo-dynamic-config` from inspected `main` `b1c37dcdf47872fb8c108699b7948b557afddf31` |
| Draft PR | [#67](https://github.com/im-tnyx/Tio-Workspace/pull/67), created 2026-12-17; review required and checks initially in progress |
| Project tracking | `PROJECT_SYNC_PENDING`; Draft PR #67 item exists, but field update was denied because the authenticated token lacks `project` write scope |
| Updated | 2026-12-17 |

## Scope and boundaries

The owner-provided GitHub screen and independent API readback show `EXPO_OWNER`, `EXPO_SLUG` and `EAS_PROJECT_ID` present as Repository Variables with the expected current values. Source resolves those values through `app.config.ts`; GitHub workflows pass repository variables. Existing Environment secrets, protection rules, project linkage and production configuration are outside scope. No hosted EAS action, preview run, release or merge is authorized by this slice.

`app.json` keeps stable platform identifiers and static app settings. `eas.json` selects the `preview` EAS environment. `mobile:go` and `mobile:dev` are explicit commands; the latter requires an installed compatible development client. Local `.env.local` may supply values outside GitHub and remains ignored.

## Evidence and open gates

- PR #67 `checks` failed at `expo install --check`: Expo expected newer versions of seven existing dependencies. Current `main` has the same older pins; the initial local offline check warned its result was unreliable. The owner authorized a bounded seven-package alignment in this Draft PR. No check exclusion or CI weakening is authorized.
- The seven direct pins in `package.json` are `expo` `~58.1.4`, `expo-blur` `~58.0.7`, `expo-router` `~58.1.1`, `expo-status-bar` `~58.0.6`, `expo-updates` `~58.0.24`, `react-native` `0.88.2` and `react-native-screens` `~4.31.0`; `package-lock.json` was regenerated. `npm ci --ignore-scripts --no-audit --no-fund`, online `npm run expo:check`, `npm run verify` (22/22), synthetic dynamic-config tests (5/5), `npm ls` for the seven direct packages and local Android `expo export` all passed. The export used synthetic identity and its temporary output was removed. No native build, iOS bundle or device validation occurred.
- Separate static reviewer inspected the seven-package diff and lockfile: no concrete security/scope finding; transitive lockfile re-resolution is wide, so exact-head CI remains the acceptance gate. Initial offline `expo:check` remained explicitly inconclusive; the later online check passed.
- `npm.cmd ci --offline --ignore-scripts --no-audit --no-fund`, `npm.cmd run verify` (22/22), synthetic `--source` and `--resolved` checks, and dynamic-config tests (5/5): PASS in this worktree. `npm.cmd run expo:check` exits 0 but warns that dependency validation is unreliable in offline mode.
- Existing Windows preview suite: 51/53 PASS; manual shell fixture exits 1 without diagnostic output and symlink fixture fails with Windows `EPERM`. The separate recovery test stalled in this executor and was terminated. Shell syntax check is unavailable because the configured `bash` returns `Access is denied`. These are not workflow acceptance.
- An independent AI agent reviewed the uncommitted diff, found the missing legacy-worker CI path trigger, and re-reviewed the correction as PASS with no remaining actionable source finding. This is an independent static assessment, not formal GitHub approval or live preview acceptance. Review scope: this branch's Expo configuration, workflows, scripts and tests.
- GitHub's live Environment inventory lacks `tnyx-expo-pr-preview-trusted`, which the reviewed workflow names. `expo-codespaces-trusted` is distinct and main-only; no silent substitution is approved.
- GitHub Repository Variables do not establish matching EAS Cloud `preview` variables. Verify those separately before any EAS build/update operation. The owner has not provided that readback.
- Auth B2 has a separate `app.config.ts` on its isolated branch; an eventual integration requires conflict resolution and review. B1 remains BLOCKED/FROZEN.
- Project #6 read access and the unique auto-created PR #67 item were verified on 2026-12-17. The first field update was rejected for missing `project` token scope. Readback showed the item still in Backlog with no partial field update. No credential scope was changed. Owner-controlled Project access or a qualified maintainer must reconcile Status, Area, Phase, Environment, Approval and Evidence after review; Priority and Risk require owner triage.

## Handoff

The owner-approved implementation commit was pushed and Draft PR #67 opened. Next action is PR review and check reconciliation. A preview deployment requires the missing Environment and EAS remote identity decisions, plus its own existing workflow authorization and checks. Merge remains separately gated.
