# SoundGig Studio — Operational & Release Runbook

This runbook covers exact local/CI verification gates, clean-clone reproducibility, release-tag packaging, rollback procedures, and platform audio troubleshooting for Windows (WASAPI) and Android (Oboe AAudio).

---

## 1. Prerequisites

- **Rust Toolchain:** `1.80+` with components `rustfmt`, `clippy`, and targets `x86_64-pc-windows-msvc` (Windows) and `aarch64-linux-android` (Android).
- **Node.js:** `v20+` / `v22+` (CI uses Node 22).
- **Tauri CLI v2:** `cargo install tauri-cli` (required for Windows NSIS packaging).
- **Android Toolchain:** JDK 17 (Temurin), Android SDK API 35, Build Tools `35.0.0`, CMake `3.22.1`, and NDK `27.0.12077973` (`ANDROID_NDK_HOME`).
- **7-Zip (`7z`):** Required to create the Windows Portable `.7z` archive.

---

## 2. Local & CI Verification Gates (Exact Parity)

Run these commands from the repository root before opening a PR or cutting a release tag. They match `.github/workflows/ci.yml`, `.github/workflows/android.yml`, and `build-windows.ps1` preflight identically.

### 2.1 Studio Frontend Gate (Run First — Tauri `generate_context!` Requires `studio/dist`)

```powershell
cd studio
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm audit --audit-level=high
cd ..
```

### 2.2 Rust Workspace Gate (Windows / Full Workspace)

```powershell
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace --jobs 2
cargo test --locked -p soundgig-host --all-features --jobs 2
```

### 2.3 Lightweight Android Native Linkage, Lint & JVM Unit Gate

```powershell
# Ensure ANDROID_NDK_HOME points to NDK 27.0.12077973
cargo build --release --locked -p soundgig-ffi --target aarch64-linux-android
# Verify ELF SONAME=libsoundgig_ffi.so and bionic NEEDED (no glibc/libstdc++)
& "$env:ANDROID_NDK_HOME\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-readelf.exe" -d target\aarch64-linux-android\release\libsoundgig_ffi.so
.\android\gradlew.bat -p android lint test --no-daemon
```

### 2.4 Targeted Safety & Documentation Audits

```powershell
# Zero-allocation real-time audio & MIDI callback proofs
cargo test --locked -p soundgig-core --test rt_alloc_audit
cargo test --locked -p soundgig-host --all-features --test rt_midi_hotplug_audit

# CSP / XSS / bridge allow-list & docs/version consistency
cd studio
npx vitest run tests/security-csp-xss.test.js tests/docs-and-version-consistency.test.js tests/pf1-hud-perf.test.js
cd ..
```

---

## 3. Clean-Clone Reproduction

Verify that the current commit builds and passes all tests from a completely clean checkout with no local untracked state or hardcoded paths:

```powershell
$dst = Join-Path $env:TEMP "soundgig-clean-verify"
if (Test-Path $dst) { Remove-Item $dst -Recurse -Force }
New-Item -ItemType Directory -Force -Path $dst | Out-Null
git archive HEAD | tar -x -C $dst

Push-Location (Join-Path $dst "studio")
npm ci
npm run lint
npm run typecheck
npm test
npm run build
Pop-Location

Push-Location $dst
$targetDir = Join-Path $env:TEMP "soundgig-clean-target"
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings --target-dir $targetDir
cargo test --locked --workspace --jobs 2 --target-dir $targetDir
cargo test --locked -p soundgig-host --all-features --jobs 2 --target-dir $targetDir
Pop-Location
```

---

## 4. Release-Tag Packaging & Checksums

Heavy packaging (Windows NSIS/Portable, Android Release APK, and API 35 emulator tests) runs on release tags (`v*`) and nightlies — never on ordinary PR pushes.

### 4.1 Pre-Tag Version Checklist

Update the version identically in all six sources (verified automatically by `studio/tests/docs-and-version-consistency.test.js`):
1. `Cargo.toml` (`[workspace.package] version`)
2. `studio/package.json` (`version`)
3. `studio/src/version.js` (`APP_VERSION`, `BUILD_NUMBER`, `BUILD_DATE`)
4. `crates/soundgig-tauri/tauri.conf.json` (`version`)
5. `android/app/build.gradle.kts` (`versionName` and monotonically incremented `versionCode`)
6. `README.md` (Version badge and Official Production Downloads heading)

### 4.2 Build Release Artifacts

```powershell
# 1. Windows NSIS Setup Installer + Portable Staging (runs full preflight gate first)
powershell -ExecutionPolicy Bypass -File .\build-windows.ps1

# Package Portable Windows archive (< 2 GiB)
7z a -t7z -mx=5 dist-windows\SoundGig-Studio-Windows-Portable.7z .\dist-windows\SoundGig\*

# 2. Android Signed ARM64 Release APK (Thin Installer by default: -PthinApk=true)
# Optional: supply release keystore via environment variables (never commit keystores)
# $env:SOUNDGIG_KEYSTORE_FILE = "..."
# $env:SOUNDGIG_KEYSTORE_PASSWORD = "..."
# $env:SOUNDGIG_KEY_ALIAS = "..."
# $env:SOUNDGIG_KEY_PASSWORD = "..."
powershell -ExecutionPolicy Bypass -File .\build-android.ps1
# Output: dist-apk-test\SoundGig-Studio-vX.Y.Z-release-test.apk (release cert ffe74061... verified)
# NEVER build a full ~2 GB .sgig-bundled APK unless the owner explicitly asks for an offline bundled APK.
# If explicitly requested, pass -FullBanks (or omit -PthinApk=true) and allow a 6 GiB Gradle heap:
# powershell -ExecutionPolicy Bypass -File .\build-android.ps1 -FullBanks
# .\android\gradlew.bat -p android assembleRelease --no-daemon "-Dorg.gradle.jvmargs=-Xmx6144m -XX:MaxMetaspaceSize=512m"
```

An owner-requested Android test build may use the current code without changing the app version. Keep it local under `dist-apk-test\` (never in published release assets); verify the release signature (`ffe74061…`), package/version metadata, size (`< 2 GiB`), and SHA-256 before handing it off.

### 4.3 Generate & Verify `SHA256SUMS.txt`

Verify all four release artifacts exist, confirm every file is `< 2 GiB`, and emit `SHA256SUMS.txt`:

```powershell
$artifacts = @(
    Get-Item "crates\soundgig-tauri\target\release\bundle\nsis\*setup.exe" -ErrorAction SilentlyContinue
    Get-Item "target\release\bundle\nsis\*setup.exe" -ErrorAction SilentlyContinue
    Get-Item "dist-windows\SoundGig-Studio-Windows-Portable.7z"
    Get-Item "dist-release\SoundGig-Studio-*-android-arm64.apk" -ErrorAction SilentlyContinue
) | Select-Object -Unique

foreach ($f in $artifacts) {
    if ($f.Length -ge 2GB) { throw "Artifact exceeds 2 GiB limit: $($f.Name)" }
}

$artifacts | ForEach-Object {
    $h = (Get-FileHash -Algorithm SHA256 -Path $_.FullName).Hash.ToLowerInvariant()
    "$h  $($_.Name)"
} | Set-Content -Encoding ascii SHA256SUMS.txt
Get-Content SHA256SUMS.txt
```

### 4.4 Tag & Push

```powershell
git tag -a vX.Y.Z -m "SoundGig Studio vX.Y.Z"
git push origin main --follow-tags
```

---

## 5. Rollback Procedure

If a release exhibits a P0/P1 regression (audio glitches, crash on startup, corrupted package, or security issue):

1. **Quarantine the bad release:** Mark the GitHub Release as a pre-release or remove the affected binary assets immediately so new downloads default to the last known good tag (e.g., `v2.6.1`).
2. **Verify prior tag integrity:** Check out the last known good tag in a clean workspace and confirm its `SHA256SUMS.txt` matches the published binaries.
3. **Revert or hotfix on `main`:** Revert the offending commit(s) via `git revert <sha>` (never force-push `main` or rewrite published tags).
4. **Re-run full parity gates** (Section 2) and cut a forward patch tag (`vX.Y.(Z+1)`) with fresh artifacts and updated `SHA256SUMS.txt`.

---

## 6. Audio Paths and Platform Troubleshooting

Sound routing depends on how the app is launched:

- Packaged Windows desktop uses the native Rust engine and WASAPI output.
- Packaged Android apps use the native Rust engine and Oboe/AAudio output on
  both tablets and phones.
- Browser-only launches use the Web Audio fallback. Check whether the Tauri or
  Android native bridge is present before applying native-host troubleshooting.
- The Android Web Audio output bridge is an opt-in proof of concept and is not
  the standard native Rust audio output path; it should not be used to diagnose
  a normal native build.

See the [audio-path matrix](./audio-path-matrix.md) for the corresponding
synthesis, samples, effects, MIDI, and output routes.

### Windows (WASAPI & Tauri v2)

| Symptom | Cause | Resolution |
|---|---|---|
| `No Audio Device` or failed stream start | Another DAW/app holds exclusive WASAPI control, or default output is disabled | Switch to another device in the HUD Audio Cockpit popover, close exclusive-mode apps, or set buffer period to `Auto` (`0`). |
| Audio crackles at `128` frames | High DPC latency or power-saving CPU governor | Increase buffer period to `256` or `512` frames in HUD Audio Cockpit; switch Windows power plan to High Performance. |
| Silence after switching output device while recording | Outdated binary or stalled device driver | Confirm `EngineSnapshot::restore()` completed (HUD shows active patch & sample rate). Check `soundgig-wasapi-host` logs; re-select the target output device. |
| Blank window or failed launch on fresh Windows 10 | Missing Microsoft Edge WebView2 Runtime | Install the Evergreen WebView2 Runtime; SoundGig keeps the window hidden on `#12141a` until the first frame paints via `sg_show_window`. |
| Build fails with missing `studio/dist` | Tauri `generate_context!` ran before Vite build | Run `cd studio && npm ci && npm run build` before `cargo test` / `cargo clippy`. |

### Android (Google Oboe AAudio & WebView)

| Symptom | Cause | Resolution |
|---|---|---|
| Audio hiccups on 4-layer Combis (Xiaomi/MIUI) | Aggressive CPU governor on `<=128`-frame bursts | `oboe_engine.cpp` automatically selects `3x` burst headroom on `<=128`-frame devices; add SoundGig Studio to Game Turbo and disable battery throttling. |
| 3+ note chords interrupted on Xiaomi tablets | System 3-finger screenshot gesture intercepts multi-touch | Disable **Take a screenshot (Slide 3 fingers down)** and **Partial screenshot** under **Settings -> Additional settings -> Gesture shortcuts**. |
| Audio stops after unplugging headphones / Bluetooth | Oboe stream disconnect callback | `SoundGigOboe` handles `onErrorAfterClose` with bounded restart backoff and replays cached engine state; if a device stays muted, background/foreground the app or toggle output. |
| App evicted when switching away briefly | Aggressive OEM LMK (Low Memory Killer) | `MainActivity` trims the `i16` `.sgig` cache safely on `onTrimMemory` / `onStop`; banks re-extract lazily on demand without restarting audio. |
| `Android NDK not found` during `build-android.ps1` | `ANDROID_NDK_HOME` not set or NDK `27.0.12077973` missing | Install NDK `27.0.12077973` via Android SDK Manager and export `ANDROID_NDK_HOME`. |
| USB-OTG MIDI controller not detected | Charge-only cable or Android USB MIDI permission not granted | Use a data-capable OTG adapter; reconnect the keyboard and accept the Android USB MIDI prompt (`MidiInputManager`). |
| Android tablet has no audio or MIDI | Tablet is running browser-only mode, the native audio stream did not start, or USB permissions were not granted | Use the packaged Android app for the native Oboe path; check startup/audio logs, confirm output volume and tablet USB-host support, then reconnect the controller and grant USB MIDI access. |

---

## Related Docs

- [Architecture & Signal Flow](./architecture.md)
- [Real-Time Allocation Audit](./rt-audit.md)
- [FFI Invariants](./ffi-invariants.md)
- [Performance Baseline](./perf-baseline.md)
- [Accessibility Audit](./accessibility-audit.md)
- [Security & Dependency Policy](../SECURITY.md)
