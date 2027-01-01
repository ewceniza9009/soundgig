# SoundGig Studio — installer and release workflow

Use this when the owner asks for an installer, APK, portable build, or release. It is a practical wrapper around `docs/runbook.md`; when the two disagree, follow the runbook and fix this reference.

## Supported installers

- **Windows setup:** NSIS `.exe` from Tauri.
- **Windows portable:** `.7z` archive.
- **Android installer:** signed release APK.

macOS/Linux packages are not currently part of the supported release set. Do not invent one without an owner-approved scope change.

## Local output locations & naming rules

### 1. Owner test builds (local-only, never published)

- **Signed release test APK (`dist-apk-test\`):**
  - Always load `untracked\.env` silently (never print secrets) and verify with `apksigner verify --print-certs` that the signer cert matches the release key (`ffe74061e9c9f35a638c04d5506575c87d0495440bb03a5502609e0284b1d05e`) — never hand over a debug-signed APK.
  - Name the APK clearly after what is being built or tested:
    - `dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk` (e.g. `dist-apk-test\SoundGig-Studio-v2.4.2-patch-fx-sfx-test.apk`, `dist-apk-test\SoundGig-Studio-v2.4.2-midi-learn-test.apk`).
  - Do not leave redundant generic `SoundGig-Studio-release.apk` duplicates in `dist-apk-test\`.
- **Windows test installer / portable (`dist-windows-test\`):**
  - When the owner asks for a Windows installer or `.exe` / portable build for testing, place it in `dist-windows-test\` with the same context-aware naming convention:
    - `dist-windows-test\SoundGig-Studio-vX.Y.Z-<context>-test-setup.exe`
    - `dist-windows-test\SoundGig-Studio-vX.Y.Z-<context>-test-portable.7z`

### 2. Full release builds ("build all installers and release all" → `dist-release\`)

- Place all release deliverables in `dist-release\` using the exact canonical filenames:
  - `dist-release\RELEASE_NOTES-vX.Y.Z.md`
  - `dist-release\SHA256SUMS-vX.Y.Z.txt`
  - `dist-release\SoundGig-Studio-vX.Y.Z-android-arm64.apk`
  - `dist-release\SoundGig-Studio-vX.Y.Z-win64-portable.7z`
  - `dist-release\SoundGig-Studio-vX.Y.Z-win64-setup.exe`
- **Retention / replacement policy for `dist-release\`:**
  - **Version bumped:** delete all old-version release files in `dist-release\` and retain **only the current version**.
  - **Same version (no version bump):** replace all files for that version in `dist-release\`.

### 3. Intermediate build staging (ephemeral)

- Windows NSIS raw output: `crates\soundgig-tauri\target\release\bundle\nsis\*setup.exe` or `target\release\bundle\nsis\*setup.exe`
- Windows portable staging: `dist-windows\SoundGig\`
- Android script raw output: `dist-apk\SoundGig-Studio-release.apk` (move/rename into `dist-apk-test\` for test builds or `dist-release\` for full releases; remove stale `dist-apk\` staging copy afterward)

`dist-windows`, `dist-windows-test`, `dist-apk`, `dist-apk-test`, `dist-release`, and all built binaries are generated/ignored output. Do not commit them.

## Pre-build gates

Before packaging anything, run the applicable gates from section 3 of `SKILL.md`. For a release candidate, use the full set:

```powershell
cd studio
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm audit --audit-level=high
cd ..
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --jobs 2
cargo test --locked -p soundgig-host --all-features --jobs 2
git diff --check
```

For Android, also run:

```powershell
cargo build --release --locked -p soundgig-ffi --target aarch64-linux-android
.\android\gradlew.bat -p android lint test --no-daemon
```

Never package from a dirty tree unless the owner explicitly asked for an ad-hoc local test build; in that case state the commit and dirty-file summary in the handoff.

## Build Windows installers

Full one-command build, including preflight:

```powershell
powershell -ExecutionPolicy Bypass -File .\build-windows.ps1
```

This builds Vite, runs the Rust preflight gates, builds the NSIS installer, and stages the portable app.

Create the portable archive separately:

```powershell
7z a -t7z -mx=5 dist-windows\SoundGig-Studio-Windows-Portable.7z .\dist-windows\SoundGig\*
```

## Build Android APK

Full one-command signed **Thin Installer** release build (`-PthinApk=true`, 5 compact core starter banks, release cert verified):

```powershell
powershell -ExecutionPolicy Bypass -File .\build-android.ps1
```

**Android default: ALWAYS build the Thin Installer APK. NEVER build a full ~2 GB `.sgig`-bundled APK unless the owner explicitly asks for an offline bundled APK.** If explicitly requested, use `-FullBanks`; if Gradle's default 4 GiB daemon then hits an out-of-memory error while packaging the ~1.9 GiB APK, assemble directly with a 6 GiB single-use heap after steps 1–3 (`studio/dist`, `libsoundgig_ffi.so`, `.sgig` sync) complete:

```powershell
powershell -ExecutionPolicy Bypass -File .\build-android.ps1 -FullBanks
.\android\gradlew.bat -p android assembleRelease --no-daemon "-Dorg.gradle.jvmargs=-Xmx6144m -XX:MaxMetaspaceSize=512m"
```

Required signing environment, supplied locally and never committed or echoed:

```powershell
$env:SOUNDGIG_KEYSTORE_FILE = "..."
$env:SOUNDGIG_KEYSTORE_PASSWORD = "..."
$env:SOUNDGIG_KEY_ALIAS = "..."
$env:SOUNDGIG_KEY_PASSWORD = "..."
```

If these are absent, `assembleRelease` now fails closed with a clear error. Debug signing is only possible by explicitly passing `-PallowDebugReleaseSigning=true` (used by the `android.yml` verification build); never hand such an APK to the owner as a release APK. Do not print these values. Do not commit a keystore, password, or `.env`. Do not upload them.

If building a local signed test APK for owner testing, move/rename into `dist-apk-test\` with a clear context name matching what is being tested, and remove the redundant generic copy:

```powershell
New-Item -ItemType Directory -Force -Path dist-apk-test | Out-Null
Move-Item dist-apk\SoundGig-Studio-release.apk dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk -Force
```

For full releases (`dist-release\`), move/rename to `dist-release\SoundGig-Studio-vX.Y.Z-android-arm64.apk` (deleting older versions if the version was bumped, or replacing all files if the version stayed the same).

## Checksums

After final artifacts exist, confirm each is under 2 GiB and hash it:

```powershell
Get-Item <artifact> | ForEach-Object {
    if ($_.Length -ge 2GB) { throw "Artifact exceeds 2 GiB: $($_.Name)" }
    $h = (Get-FileHash -Algorithm SHA256 -Path $_.FullName).Hash.ToLowerInvariant()
    "$h  $($_.Name)"
}
```

For an owner-supplied local APK, produce one line in that same form so the owner can verify what they received.

## Release-tag workflow

1. Confirm owner explicitly asked for a release or version bump.
2. Update all six version sources together:
   - `Cargo.toml`
   - `studio/package.json`
   - `studio/src/version.js`
   - `crates/soundgig-tauri/tauri.conf.json`
   - `android/app/build.gradle.kts`
   - `README.md`
3. Run `studio/tests/docs-and-version-consistency.test.js` and the applicable full gates.
4. Build the requested installers.
5. Generate and verify checksums.
6. Tag only after owner approval:

```powershell
git tag -a vX.Y.Z -m "SoundGig Studio vX.Y.Z"
git push origin main --follow-tags
```

7. Confirm GitHub Actions publishes only the artifacts the owner approved. Do not attach extra assets.

## Asking-for-APK workflow

When the owner asks for a signed release APK installer:

1. Confirm scope: local signed test APK (`dist-apk-test\`) or full release (`dist-release\`). Default is local test (`dist-apk-test\`).
2. Confirm version consistency, commit/worktree state, and required gates.
3. Load `untracked\.env` silently into the process environment (never print values) and run `build-android.ps1`.
4. Verify with `apksigner verify --print-certs` that the APK is signed with the release certificate (`ffe74061…`), never the Android Debug fallback.
5. Move/rename the output into `dist-apk-test\SoundGig-Studio-vX.Y.Z-<context>-test.apk` (named after what is being built/tested), or `dist-release\SoundGig-Studio-vX.Y.Z-android-arm64.apk` for a full release.
6. Confirm `< 2 GiB`, generate and report the SHA-256, and report the exact local path.

Do not attach an APK to a GitHub release unless the owner explicitly requests it (for `v2.4.0`, all three installers — Windows setup `.exe`, Windows portable `.7z`, and signed Android arm64 `.apk` — were explicitly approved and published).

## Rollback basics

If a packaged build is bad, do not force-push or rewrite a tag. Quarantine the bad asset, revert on `main`, rebuild, and cut a forward patch tag after gates pass. Full rollback steps live in `docs/runbook.md` §5.
