# Expo Go Projects card after main merge

| Field | Value |
|---|---|
| Status | Ready for Review |
| Objective | After a successful `main` push check, publish Android and iOS SDK-runtime updates so the Expo Go Projects card points at that exact latest main commit |
| Implementation owner | Codex root |
| Previous agent | None for this slice |
| Last commit agent | Codex root; latest code commit `dcc2ab3acb2cd665a5cf7f76742f56b76ec8e5ee`; publisher implementation `06673bb539d093daec20c0fcfc98553f916f637b` |
| Approval | Owner explicitly approved adding the prepared publisher to PR #67 and committing/pushing it in the active conversation |
| Branch | `tnyx/expo-dynamic-config`, [PR #67](https://github.com/im-tnyx/Tio-Workspace/pull/67), based on prior HEAD `b2b9aae7a28efb5df70185f626feae9edba500ad` |
| Base / dependency | PR #67 supplies environment-driven Expo identity and the main-card publisher together; review, merge and hosted publication remain separate gates |
| Project item | Project #6 discovery/synchronization pending; no private item identity recorded |
| Latest Project sync | `PROJECT_SYNC_PENDING`; the read-only Project CLI attempt on 2026-12-18 was unavailable; no item write or readback claimed |
| Environment | Offline local tests now; hosted EAS preview and phone card remain unverified |
| Risk / blockers | Existing `eas-preview` secret name and remote Expo environment values need independent verification; main publisher must never publish to a native channel or stale main |

## Scope and acceptance

- Use the existing pinned EAS CLI, `eas-preview` Environment and Repository Variables. Keep the normal fingerprint-runtime preview unchanged.
- On a successful `main` push, prepare both platform bundles without Expo credentials. Publish only after exact-source and latest-main checks; expose the Expo token only to the final step.
- Publish to a separate Expo Go SDK branch. Do not route it to a native build channel, wake Codespaces, queue native builds, or publish PR source automatically.
- Verify first-branch order, both SDK runtimes, clean source commit and EAS update identities. Fail without claiming card alignment if post-publication readback is uncertain.
- Run local source/config tests and relevant repository checks. Hosted EAS publication and phone launch require a separately authorized merge and post-merge readback.

## References and boundaries

- [Agent contract](../../../AGENTS.md), [current context](../../current.md), [preview guide](../../../docs/28-LABELED-EXPO-PR-LIVE-PREVIEW.md), [Project operations](../../../.github/PROJECTS.md).
- [TK-Money main card workflow](https://github.com/im-tnyx/TK-Money/blob/main/.github/workflows/mobile.yml) is the reviewed behavior reference. Tio-Workspace keeps its own project identity and preview controls.
- No Auth/B1 security acceptance, production release, native APK/IPA build, hosted Supabase change, merge, or Project Done transition is implied.

## Changed files

`.github/workflows/phase1-shell.yml`, `.github/scripts/expo-main-card.mjs`,
`.github/scripts/verify-expo-ota-bundle.mjs`, `app.config.ts`,
`tests/expo-main-card.test.mjs`, `tests/expo-dynamic-config.test.mjs`,
`docs/28-LABELED-EXPO-PR-LIVE-PREVIEW.md`, `.ai/current.md`, and this record.

## Validation and limits

- `npm ci --offline --ignore-scripts --no-audit --no-fund`: PASS.
- `npm run verify`: PASS, including the 22 repository tests.
- `node --test tests/expo-dynamic-config.test.mjs tests/expo-main-card.test.mjs`: 13/13 PASS.
- Both-platform local Expo export with synthetic identity and SDK runtime: PASS; existing OTA verifier passed after a narrow Windows path fix. Export output was removed.
- Workflow YAML parse, Node syntax and `git diff --check`: PASS.
- Broader existing Windows preview test run: 58/60 PASS, 2 FAIL on the previously observed shell fixture and Windows symlink `EPERM`; no hosted preview conclusion follows from it.
- Hosted EAS publication, credential/environment inventory, first-branch readback and device card launch: NOT RUN. Expo's SDK runtime compatibility remains dependent on the installed Expo Go version.

## Review and handoff

An independent read-only AI reviewer inspected the prepared source diff. It found
one missing PR check path for the OTA verifier; that exact path was added and
re-read. Static verdict: **PASS**, with no remaining actionable source finding.
This is not formal GitHub approval. Merge authorization: not granted. Project
reconciliation: `PROJECT_SYNC_PENDING` until exact current item discovery and
field readback are available. After PR #67 receives review and separate merge
approval, verify the Action run, EAS branch and both updates, then test the
actual Expo Go card on a compatible device.

At PR HEAD `1b8d8a436cd29433828fa3546571ccaead775bcd`, a new independent
read-only AI review reported two UUID regex concerns in Codespaces sync scripts.
Direct source readback showed the labeled Live regex already used the correct
`8-4-4-4-12` shape, so that finding was not reproduced. The legacy sync regex
used `8-4-4-12` and rejected every valid project UUID. The correction adds the
missing group and a source-contract test for both paths. Targeted Expo tests
passed 14/14 and `npm run verify` passed 22/22. This local correction does not
establish hosted Codespaces or EAS behavior. PR #67 is now ready for review,
but no formal approval or required App-owned guard result was observed.
The same independent AI reviewer re-read the five-file corrective delta,
retracted the first finding and returned **PASS** with no remaining actionable
source finding. This remains a static review, not formal GitHub approval.
