# Synthetic device proof

Use only a fresh disposable development simulator with the [owner-run stack](local-compose/OWNER-RUN.md). Require the six original pinned services, disposable DB identity, private database and loopback-only published ports. Follow the native broker, profile and resource setup in order. Leave Storage off. Never reuse a personal simulator, hosted credential, real address or workout file.

1. Install locked packages and run `npm run verify` and `node --test tests/expo-dynamic-config.test.mjs`. CI discovers the device tests via `tests/*.test.ts`. Use `EXPO_NO_DOTENV=1`, local placeholder Expo identifiers, `EXPO_PUBLIC_AUTH_MODE=local-native-b2` and the development build for this mode. Check the generated app identifier, SQLCipher build flag, disabled updates and Android backup flag. Never use Expo Go or publish the probe.
2. For this isolated debug session only, serve `experiments/task06i/b2-offline/device-proof.ts` as the entry instead of the router. Set `EXPO_PUBLIC_B2_DEVICE_PROBE=1`, `EXPO_PUBLIC_B2_API_URL=http://127.0.0.1:55821` and the disposable public anon key in `EXPO_PUBLIC_B2_ANON_KEY`. Do not pass server environment variables to Metro. Bridge only the selected simulator to local Metro, gateway 55821 and synthetic Mailpit 55824. Verify the target before every bridge, launch and stop.

## Windows native build

Use the locked toolchain. Inspect the affected Ninja target with `-n -d explain` and confirm that the reported prefab file exists. Here Ninja treated a 262-character path containing `..` as missing and repeatedly regenerated the manifest. The shorter staging path was 220 characters. Gesture Handler and app codegen also produced long object paths. The optional [Gradle init script](device-build.gradle) changes only these three staging directories. No dependency, cache or system policy change is required.

For a generated Android project with `expo.sqlite.useSQLCipher=true`, run the following in a dedicated PowerShell session at the worktree root. Use an unused drive letter and the local development environment from step 1. Offline mode needs the locked Gradle distribution and dependencies already cached.

~~~powershell
$dist = (New-Item -ItemType Directory -Force -Path dist).FullName
if (Test-Path X:\) { throw 'Choose a free drive' }
subst.exe X: $dist
if ($LASTEXITCODE) { throw 'Alias unavailable' }
try {
  $env:B2_ANDROID_DIST = 'X:'
  $env:EXPO_PUBLIC_AUTH_MODE = 'local-native-b2'
  $gradle = (Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists\gradle-9.4.1-bin" -Recurse -Filter gradle.bat | Select-Object -First 1).FullName
  if (!$gradle) { throw 'Locked Gradle unavailable' }
  Push-Location android
  try {
    & $gradle :app:assembleDebug -PreactNativeArchitectures=x86_64 --init-script ../experiments/task06i/b2-offline/device-build.gradle --max-workers=3 --offline --no-daemon
    if ($LASTEXITCODE) { throw 'Build failed' }
  } finally { Pop-Location }
} finally {
  if (subst.exe | Where-Object { $_ -eq "X:\: => $dist" }) { subst.exe X: /D }
}
~~~

Verify `emulator.exe -accel-check`, boot with acceleration required, confirm the intended AVD name, API, ABI and empty target package. Inspect the APK manifest and packaged backup and transfer rules. Use `EXPO_OFFLINE=1` and `--localhost` for Metro. This Expo CLI treats the command-line offline and localhost options as mutually exclusive. Confirm the listener is on loopback, the probe entry is served and updates are disabled.

## Android acceptance

Use the development package on the dedicated synthetic emulator only. Require a new process ID for each cold start. Reject failures, hot reloads and missing markers. Filter proof events by process ID and retain only fixed outcomes. Never retain raw logs, identity, keys, tokens, codes or database bytes in evidence.

1. Require `B2_PROOF_CREATE_PASS`. This covers initial and incomplete profile denial, live eligibility, encrypted marker reopen, header checks and unkeyed and intentionally wrong-key SQLCipher read failures. Verify the device record is an encrypted SecureStore AES envelope with a Keystore suffix, without printing its contents. This does not establish hardware backing.
2. Separately run the emulator's own `/system/bin/sqlite3` under the debug package UID. Require an empty cipher-version result and a successful in-memory create, insert and read. A read-only schema query on `files/b2-device-v1.db` must specifically report “not a database”. An absent binary, failed positive control, inaccessible file or generic exception is inconclusive.
3. Stop the app, remove gateway and Mailpit bridges, keep Metro and cold start. Require `B2_PROOF_OFFLINE_PASS` with the gateway unreachable. Restore only the gateway bridge, cold start and require `B2_PROOF_REVALIDATE_LOCK_PASS`.
4. Restore the Mailpit bridge too. Cold start for fresh synthetic enrollment and require `B2_PROOF_MISMATCH_PASS`. Cold start again for `B2_PROOF_RETAINED_LOCK_PASS`. Check that the encrypted file digest stayed unchanged across logout, mismatch and restart.
5. Only on this disposable AVD, stop the app and temporarily stage **only** the encrypted sentinel in a private emulator-local directory. Verify its digest. Uninstall only the synthetic package, reinstall the identical APK and confirm absence of both database and preferences. Restore only the encrypted file into the app sandbox, verify the digest and remove the temporary copy. Keep both bridges for fresh enrollment. Require `B2_PROOF_ORPHAN_PASS`, unchanged ciphertext and no new binding, vault record or persisted session. For **both** mismatch and orphan, also require `LOCAL_B2_REJECTED_SESSION_LOGOUT_CONFIRMED` in the same process before accepting the result. An ordinary failed login does not demonstrate this boundary.
6. Retain sanitized stage outcomes, build identity, platform and teardown readback privately. Remove only owned bridges, stop the dedicated simulator and Metro, restore any temporary entry override and perform the runbook's exclusive stack cleanup. Never erase a retained user store.

The harness keeps one protected installation record and one encrypted synthetic sentinel. SecureStore and SQLite have separate durability boundaries. A surviving pending record can resume with fresh same-owner authorization and an intact marker or initialize if no file exists. A damaged store, orphan file, failed compensating write, process death during publication or ambiguous OS storage loss requires separate investigation. No automatic repair or alternate binding. Offline access needs an intact verified record and matching cached SDK session. It cannot detect fresh remote revocation or authorize a server operation. Explicit denial locks offline access. Local-only access never opens Home.

Record Android and iOS separately. The ciphertext-only simulation does not cover real cloud restore or OEM transfer. Keep hardware custody, physical migration, recovery and iOS Keychain, backup and lifecycle acceptance separate. This development fixture provides no production readiness or recovery guarantee.
