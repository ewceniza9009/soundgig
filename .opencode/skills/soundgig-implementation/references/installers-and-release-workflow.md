# SoundGig Studio — installer and release workflow

Use this when the owner asks for an installer, APK, portable build, or release. It is a practical wrapper around `docs/runbook.md`; when the two disagree, follow the runbook and fix this reference.

## Supported installers

- **Windows setup:** NSIS `.exe` from Tauri.
- **Windows portable:** `.7z` archive.
- **Android installer:** signed release APK.

macOS/Linux packages are not currently part of the supported release set. Do not invent one without an owner-approved scope change.

## Local output locations

- Windows NSIS setup: `crates\soundgig-tauri\target\release\bundle\nsis\*setup.exe` or `target\release\bundle\nsis\*setup.exe`
- Windows portable staging: `dist-windows\SoundGig\`
- Windows portable archive: `dist-windows\SoundGig-Studio-Windows-Portable.7z`
- Android signed APK: `dist-apk\SoundGig-Studio-release.apk`
- Owner-facing locally named APK: keep the canonical output, then copy to `dist-apk\SoundGig-Studio-vX.Y.Z-<context>.apk`
- Checksums: generate beside the artifacts, or at repo root for a release as `SHA256SUMS.txt`

`dist-windows`, `dist-apk`, and all built binaries are generated/ignored output. Do not commit them.

## Pre-build gates

Before packaging anything, run the applicable gates from section 3 of `SKILL.md`. For a release candidate, use the full set:

```powershell
cd studio
npm ci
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

Full one-command signed release build:

```powershell
powershell -ExecutionPolicy Bypass -File .\build-android.ps1
```

Required signing environment, supplied locally and never committed or echoed:

```powershell
$env:SOUNDGIG_KEYSTORE_FILE = "..."
$env:SOUNDGIG_KEYSTORE_PASSWORD = "..."
$env:SOUNDGIG_KEY_ALIAS = "..."
$env:SOUNDGIG_KEY_PASSWORD = "..."
```

If these are absent, Gradle falls back to the debug signing key. Do not hand that to the owner as a release APK. Do not print these values. Do not commit a keystore, password, or `.env`. Do not upload them.

If a dedicated filename is useful for owner testing, copy after a successful build:

```powershell
Copy-Item dist-apk\SoundGig-Studio-release.apk dist-apk\SoundGig-Studio-v2.3.4-<context>.apk
```

For v2.3.4, preserve the earlier verified test APK at `dist-apk\SoundGig-Studio-v2.3.4-FX-PRs-18-19-20.apk` and the FX-history owner-test APK at `dist-apk\SoundGig-Studio-v2.3.4-FX-history-PR22-test.apk`. Both are local-only; neither is a published release asset.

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

When the owner asks for an APK installer:

1. Confirm scope: local signed test APK or published release asset. Default is local only.
2. Confirm version consistency, commit cleanliness, and required Android gates.
3. Run `build-android.ps1`.
4. Copy/rename the canonical output into `dist-apk` with an explicit version/context name.
5. Generate and report the SHA-256.
6. Tell the owner the exact local path and whether it is test-only or release-intended.

Do not attach an APK to a GitHub release unless the owner explicitly requests it. v2.3.4 is Windows-only; the Android APK remains test-only unless that scope is explicitly reopened.

## Rollback basics

If a packaged build is bad, do not force-push or rewrite a tag. Quarantine the bad asset, revert on `main`, rebuild, and cut a forward patch tag after gates pass. Full rollback steps live in `docs/runbook.md` §5.
