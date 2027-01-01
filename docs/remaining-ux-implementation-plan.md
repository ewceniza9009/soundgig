# Remaining UX / Product Implementation Plan

Status date: 2027-01-02 (revised after direct push + staged other-AI work)

This plan lists the remaining work after the direct `7884f9e` commit to `main`, the old local feature branches, and the old mixed worktree.

## Actual current repository state

This section records the repository baseline that this plan was written against. The following local worktree implementation has since been applied without commits:

- Global Undo/Redo state and controls, including the global history storage module.
- Patch/Rig change preview.
- Smart search aliases and most-used ordering.
- Automatic gig backup validation, migration, retry, and status handling.
- Session timeline, health report, and crash recovery export actions.
- Setlist current/next highlighting and cue countdown.
- Initial same-Wi-Fi Android/Windows gig transfer with PIN/token pairing and restore confirmation.

Still open from this plan: broader missing-asset repair coverage, interactive first-run actions, detailed patch loading/progress UI, the manual screen-reader audit (owner opted out), QR pairing/discovery, cross-device hardware testing, and richer merge/retry behavior for local sync. Android now preserves the current sound when an enabled bank cannot be resolved. See section 5 for the sync implementation boundary.

The other AI/model instructed by the owner pushed a direct commit to `main`.

Current `main` / `origin/main`:

- Commit: `7884f9e`
- Title: `feat(studio): add health dashboard, crash recovery, auto gig backup, a11y/gestures, and setlist timeline`
- Author metadata: owner account
- No PR exists for this commit
- It was a direct commit to `main`, not a PR merge

### FAST TRUTH

- Current branch: `fix/crash-recovery-reopen`
- Current HEAD: `7884f9e`
- Current branch has staged + unstaged changes
- Staged diff: 50 files, 3,518 insertions, 154 deletions
- `gig-hud.js` and `workstation-hud.css` are `MM`
- Current staged diff is a different later workset, not the old `feature/cross-device-sync` worktree
- Current staged diff includes:
  - Android `LocalSyncServer.kt`
  - Windows `local_sync.rs`
  - `local-sync-modal.js`
  - `global-history.js`
  - `change-preview.js`
  - patch-search aliases/use-count changes
  - full/rig backup changes
  - FFI changes
  - guide changes
- Current staged diff does not include:
  - `studio/package.json` / `package-lock.json` QR dependency
  - `android/app/build.gradle.kts` NanoHTTPD dependency
- Current staged local sync source is therefore not validated as buildable on the current staged diff.
- Current `main` does not contain:
  - `global-history.js`
  - `change-preview.js`
  - cross-device sync modal/storage
  - Android `SyncServer.kt`
  - Windows local sync server
  - QR dependency/UI
- Current `main` does contain direct commit `7884f9e` with health dashboard, crash recovery, auto backup, a11y/gestures, and setlist timeline.
- Current local feature branches still point to old `641d94f`.
- No PR exists for `7884f9e`.
- No PR exists for the current staged later work.
- No push exists for the current staged later work.
- The current staged diff is mixed and must be split before PR creation.

Exact commit diff from the old local base `641d94f`:

- 42 frontend files changed
- 2,709 insertions
- 57 deletions
- No Android `SyncServer.kt`
- No cross-device sync modal/storage
- No `Cargo.toml` / `Cargo.lock` cross-device sync dependencies
- No `studio/package.json` / `package-lock.json` QR dependency
- No `global-history.js`

Current branch:

- `fix/crash-recovery-reopen`
- HEAD: `7884f9e`
- `main` / `origin/main`: `7884f9e`
- Current worktree has staged + unstaged changes
- `gig-hud.js` and `workstation-hud.css` are `MM`
- The plan document is staged as an added file
- `main` and `origin/main` both point to `7884f9e`

Local feature branches:

- All later feature branches still point to old commit `641d94f`
- They are stale and do not contain the current `main` commit
- `feature/cross-device-sync` is stale at `641d94f`
- `fix/crash-recovery-reopen` is the current branch at `7884f9e`
- The old mixed uncommitted worktree was not preserved in those local feature branches

The old mixed worktree changes were replaced/lost from the local worktree. The direct commit `7884f9e` contains a subset of the old work. Some source areas are absent from current `main` and must be reimplemented or recovered.

Another staged diff now exists on `fix/crash-recovery-reopen`. It contains a different later workset:

- Android `LocalSyncServer.kt`
- Android `MainActivity.kt` local sync commands
- Android `LocalSyncServerTest.kt`
- Windows `crates/soundgig-tauri/src/local_sync.rs`
- Windows `main.rs` local sync manage/commands
- `studio/src/components/local-sync-modal.js`
- `studio/src/css/local-sync.css`
- `studio/src/storage/global-history.js`
- `studio/src/utils/change-preview.js`
- `studio/src/utils/keyboard-chord-trace.js`
- `studio/src/utils/search-ui.js`
- `studio/src/components/triton-workstation-ui.js` patch alias/use-count changes
- `studio/src/components/user-sound-import-modal.js`
- `studio/src/storage/full-gig-backup.js`
- `studio/src/storage/rig-backup.js`
- `studio/src/storage/fx-patch-memory-runtime.js`
- `studio/tests/change-preview.test.js`
- `studio/tests/global-history.test.js`
- `studio/tests/patch-search-aliases.test.js`
- `studio/tests/auto-gig-backup.test.js`
- `crates/soundgig-ffi/src/lib.rs`
- `docs/LLM_PROJECT_GUIDE.md`
- `docs/remaining-ux-implementation-plan.md`

This staged diff is not committed or pushed.

Current staged diff size:

- 50 files changed
- 3,518 insertions
- 154 deletions
- 50 staged files
- `gig-hud.js` and `workstation-hud.css` also have unstaged changes

The staged local sync source currently may not build without dependency manifest changes:

- Android `LocalSyncServer.kt` imports NanoHTTPD, but `android/app/build.gradle.kts` is not staged.
- `local-sync-modal.js` imports `qrcode`, but `studio/package.json` / `package-lock.json` are not staged.
- Windows `local_sync.rs` uses dependencies in `crates/soundgig-tauri/Cargo.toml` / `Cargo.lock`; current staged diff has Cargo lock/toml changes, so validate exact dependency set.

The staged diff also contains native FFI changes, UI responsiveness changes, patch alias/use-count changes, backup changes, and guide changes. It is a mixed diff and must be split before any PR.

---

## Source present on current `main`

The following source areas are present on current `main`:

- Live Gig Safety
- Missing Asset Recovery
- Setlist next-song confidence preview
- Automatic Gig Backup/Restore
- Recent/Favorite Rig strip
- Smart Patch Search recent/favorite + keyword search
- MIDI Learn visual confirmation
- MIDI user profiles
- Touch gesture settings
- Searchable quick reference
- Interactive onboarding `TRY THIS`
- Performance Health Dashboard
- Session Timeline
- Crash Recovery modal
- Accessibility settings
- Setlist section timeline / next cue
- Premium top brand lockup
- Accent-derived keyboard ripple colors
- High-contrast broken chord trace
- Chord trace accent follows selected accent
- Top 5 / remaining animation helpers and surfaces
- ARP step rail
- Setlist now/next line
- Stage grand reveal
- HUD/Media text crossfade
- Split boundary morph
- FX numeric curve/knob motion surfaces

The following source areas are absent from current `main`:

- Global Undo/Redo source (`global-history.js`)
- Global Undo/Redo UI/history
- Patch/Rig "What Changed?" preview
- Cross-device sync modal
- Cross-device sync storage
- Android `SyncServer.kt`
- Android native sync bridge commands
- Windows Tauri sync server commands
- QR dependency / QR UI
- Auto-send/auto-receive cross-device exchange

Current `main` therefore has a partial subset of the old local mixed work, not the full worktree.

---

## Source status after the direct push

### Present on current `main`

- Live Gig Safety
- Missing Asset Recovery
- Setlist next-song confidence preview
- Automatic Gig Backup/Restore
- Recent/Favorite Rig strip
- Smart Patch Search
- MIDI Learn visual confirmation
- MIDI user profiles
- Touch gesture settings
- Searchable quick reference
- Interactive onboarding `TRY THIS`
- Performance Health Dashboard
- Session Timeline
- Crash Recovery modal
- Accessibility settings
- Setlist section timeline / next cue
- Premium brand redesign
- Accent ripple/chord trace
- Earlier animation work

### Absent from current `main`

- Global Undo/Redo
- Patch/Rig "What Changed?"
- Cross-device sync source
- QR dependency / QR UI
- Android/Windows local HTTP server source
- Auto-send/auto-receive exchange

### Partial on current `main`

- Missing Asset Recovery covers Setlist patch/backing-track links, but not every `.sgig`, custom bank, media file, or soundbank surface.
- Automatic Backup exists, but needs integrity/version/retry/status hardening.
- Accessibility settings exist, but full screen-reader/keyboard/color-blind audit remains.
- Setlist timeline exists, but lyric line highlighting/cue countdown remains.
- Detailed Patch Load Progress remains partial.
- First-run tour exists, but full interactive guided actions remain.

---

## 1. Complete the safe first phase

### 1.1 Global Undo / Redo — include FX

Current status:

- Global Undo/Redo source is absent from current `main`.
- The old local worktree had `global-history.js`, but it was not preserved in local feature branches.
- Global Undo/Redo must be reimplemented or recovered.
- Existing FX Undo remains a separate 15-step stack.
- FX rack state is not included in a global history.

Remaining work:

- Add FX snapshot to global history entries.
- Restore FX snapshot on Undo/Redo.
- Sync native Rust FX after restore.
- Preserve the existing 15-step FX Undo behavior.
- Add a clear distinction between:
  - Global Undo/Redo
  - FX Rack Undo
- Add tests for FX Undo/Redo and rapid patch-switch behavior.

PR boundary:

- `feat: global undo redo fx state`

### 1.2 Missing Asset Recovery — complete every surface

Current status:

- Setlist patch/backing-track missing assets are detected.
- `USE LINKED RIG`, `REMOVE PATCH LINK`, `RE-ADD TRACK`, `REMOVE TRACK LINK`, and `RECHECK` exist.
- Current `main` contains this partial Setlist recovery.

Remaining work:

- Detect missing `.sgig` bank files.
- Detect missing custom patch storage entries.
- Detect missing user bank imports.
- Detect missing media files/placeholder tracks.
- Detect missing split preset references.
- Detect missing Rig slot references.
- Show exact missing asset type and linked song/rig.
- Offer:
  - Repair
  - Find File
  - Download
  - Use Linked Rig
  - Remove Link
  - Keep Missing
- Never silently use a different patch/bank.
- Preserve Setlist/Rig links after recovery.
- Add tests for missing patch, missing track, missing bank, missing custom patch, and missing split.

PR boundary:

- `feat: complete missing asset recovery`

### 1.3 Automatic Gig Backup / Restore — harden and expose status

Current status:

- Daily automatic local snapshot exists.
- Snapshot before risky changes exists.
- `RESTORE LAST GIG` exists.
- Full `.sgbackup.json` export/import exists.
- Current `main` contains this source.

Remaining work:

- Show last backup timestamp and status in HUD/License modal.
- Retry failed backup writes.
- Detect quota/storage failures.
- Add backup integrity validation.
- Add backup schema/version migration.
- Confirm restore before reload.
- Show recovered/missing sections after restore.
- Add automatic backup before:
  - Patch switch
  - Rig recall
  - Split change
  - Setlist reorder/delete
  - Full backup import
- Add tests for quota failure, malformed backup, version migration, and restore.

PR boundary:

- `feat: hardened automatic gig backup`

---

## 2. Complete live performance speed

### 2.1 Smart Patch Search — improve search quality

Current status:

- `RECENT` and `FAV` tabs exist.
- Favorite toggle per sound exists.
- Recent sound tracking exists.
- Mood/instrument keyword search exists.
- Current `main` contains RECENT/FAV and keyword search.

Remaining work:

- Search by mood/genre/category.
- Search aliases:
  - `warm`, `bright`, `dark`, `worship`, `ballad`, `rnb`, `bass`, `lead`, `pad`, `rhodes`, `ep`
- Add "Most Used" list.
- Add "Similar Sounds".
- Add recent/frequent/favorite sections in the search sheet.
- Keep search fast with 100+ presets.
- Add tests for aliases, category filtering, recent/favorite ordering.

PR boundary:

- `feat: smart patch search quality`

### 2.2 Recent / Favorite Rig Strip — improve workflow

Current status:

- Recent/Favorite Rig strip exists.
- Favorite current rig toggle exists.
- One-tap recall exists.
- Current `main` contains the recent/favorite rig strip.

Remaining work:

- Add 8–10 visible recent/favorite slots.
- Add drag reorder for favorites.
- Add favorite rename.
- Add missing rig warning.
- Add Rig preview before recall.
- Add compact mobile layout.
- Add tests for favorite persistence, reorder, missing rig, and recall.

PR boundary:

- `feat: rig history strip workflow`

### 2.3 Patch / Rig "What Changed?" — improve preview

Current status:

- Patch/Rig "What Changed?" is absent from current `main`.
- The old local worktree had `previewSoundChange()` / `previewRigChange()`, but that source was not preserved in local feature branches.
- This feature must be reimplemented or recovered.

Remaining work:

- Show exact layer names/instruments.
- Show exact split zone ranges.
- Show exact FX preset names.
- Show exact transpose.
- Show exact master volume.
- Show missing asset warning in preview.
- Show "No change" fields.
- Add preview for Setlist song recall.
- Add preview for MIDI rig-next/rig-prev.
- Add tests for exact diff output.

PR boundary:

- `feat: what changed preview`

---

## 3. Complete first-run and discoverability

### 3.1 Interactive First-Run Tour

Current status:

- Existing Quick-Start Tour.
- Existing onboarding spotlight.
- Existing skip gate.
- `TRY THIS` button exists.
- Current `main` contains the existing tour, spotlight, skip gate, and `TRY THIS`.

Remaining work:

- Interactive guided sound switch.
- Interactive guided split setup.
- Interactive guided rig save.
- Interactive guided setlist capture.
- Interactive guided FX recall.
- "Try it now" actions.
- Remember skipped steps.
- Resume incomplete tour.
- Add tests for target selection, click/focus, skip, resume.

PR boundary:

- `feat: interactive first-run tour`

### 3.2 In-App Quick Reference — complete reference content

Current status:

- Searchable keyboard shortcuts.
- Touch gestures reference.
- MIDI Learn/Profiles reference.
- Setlist Stage reference.
- Current `main` contains searchable quick reference and added reference groups.

Remaining work:

- Patch search syntax.
- Rig/Setlist controls.
- Stage tools.
- Touch gestures.
- Troubleshooting.
- MIDI mapping.
- Add "Copy command" / "Try this".
- Add tests for search and README parity.

PR boundary:

- `feat: complete quick reference`

---

## 4. Complete Diagnostics / Accessibility

### 4.1 Performance Health Dashboard — harden

Current status:

- Health Dashboard exists.
- Current `main` contains the dashboard.
- Native/Web mode, output, sharing, latency, XRuns, DSP, voices, RAM, banks, patch, MIDI, battery, rig, crash are shown.

Remaining work:

- Real battery level support on Android/Windows.
- Real CPU usage.
- Real USB MIDI device name.
- Real current audio route identity.
- Real missing bank count from native status.
- Health warning thresholds.
- Copy/export health report.
- Clear old crash report.
- Add tests for all snapshot fields and warnings.

PR boundary:

- `feat: hardened performance health`

### 4.2 Session Timeline — harden

Current status:

- Latest 100 events stored.
- Latest 20 shown in Health Dashboard.
- Patch, rig, setlist, FX, audio, crash events recorded.
- Current `main` contains timeline storage and dashboard rendering.

Remaining work:

- Record MIDI device change.
- Record bank repair/download.
- Record patch load error.
- Record device reconnect.
- Record crash/recovery.
- Record backup/restore.
- Record sync send/receive.
- Export timeline JSON.
- Clear timeline.
- Add tests for event limits, ordering, persistence.

PR boundary:

- `feat: complete session timeline`

### 4.3 Full Crash Recovery

Current status:

- Unexpected-shutdown detection.
- Recovery report modal.
- Recovered sound/layers/split/setlist count.
- Missing asset report.
- Keep/Clear recovery.
- Current `main` contains the crash recovery modal.

Remaining work:

- Human-friendly "Restore Last Gig?" dialog.
- Show exact recovered/missing data.
- Restore full auto backup before session restore.
- Offer "Restore Last Gig" vs "Keep Current".
- Export crash log.
- Clear recovery safely.
- Add tests for crash detection, session restore, missing asset report.

PR boundary:

- `feat: full crash recovery`

### 4.4 Complete Accessibility

Current status:

- Text size Normal/Large/XL.
- No-motion.
- High contrast.
- Live announcements for patch/rig/split/PANIC.
- Existing focus-visible/reduced-motion support.
- Current `main` contains text size, no-motion, high contrast, and live announcements.

Remaining work:

- Full keyboard navigation for patch browser.
- Full keyboard navigation for setlist.
- Full keyboard navigation for rig strip.
- Full keyboard navigation for MIDI profiles.
- Screen-reader announcement for:
  - Patch load complete/error
  - Rig recall complete/error
  - Split change
  - Setlist next/now
  - Missing asset
  - Backup/restore
  - Sync send/receive
- Color-blind-safe active states.
- Explicit icons/text in addition to color.
- Text scaling without overlap.
- Full NVDA/TalkBack packaged-build audit.
- Add accessibility regression tests.

PR boundary:

- `feat: complete accessibility workflow`

### 4.5 Setlist Notes — lyric/cue countdown

Current status:

- Section timeline.
- Tap-to-jump sections.
- `NEXT CUE`.
- Existing chord chart, lyrics/chords, cues, transpose, auto-scroll.
- Current `main` contains section timeline and next cue.

Remaining work:

- Active lyric line highlighting.
- Tap-to-highlight current section.
- Cue countdown.
- "Next cue" auto-advance.
- Section timeline progress.
- Current section indicator.
- Chord chart/lyrics line sync.
- Add tests for cue parsing, current section, countdown.

PR boundary:

- `feat: setlist lyric cue timeline`

### 4.6 Detailed Patch Load Progress

Current status:

- Fixed `LOADING` badge during native bank extraction.
- Current `main` still has only the fixed badge.
- Local worktree rejects an enabled unresolved bank before native patch swap, so the previous sound stays active after failed load.

Remaining work:

- Bank name.
- Progress percentage.
- Current/total bank count.
- Keep old sound active until new patch is ready (implemented for Android extraction/load and unresolved-bank failure).
- Fallback to previous sound on load error (implemented by rejecting unresolved-bank patches before `swap_patch_preserve_fx`).
- Show error with repair/download action.
- Add tests for load start, progress, complete, error, fallback.

PR boundary:

- `feat: detailed patch load progress`

---

## 5. Complete Cross-Device Sync

Local implementation status (2027-01-01): the first same-Wi-Fi transfer path is now present in the local worktree on Android and Windows. It uses a temporary HTTP listener, six-digit PIN pairing, a random token for later transfers, private-network peer checks, a 2 MiB backup body limit, and an import confirmation with an automatic local snapshot. Cloud sync is out of scope. QR display/discovery, merge conflict resolution, retry/backoff, background operation, and real-device/router testing remain open. The owner chose local Wi-Fi + PIN/token, opted out of the manual NVDA/TalkBack packaged audit, and chose to keep the current sound active until a new patch is ready.

### 5.1 Server foundation

Current status:

- Cross-device sync source is absent from current `main`.
- Android `SyncServer.kt` is absent.
- Cross-device sync modal/storage is absent.
- Windows Tauri sync server commands are absent.
- Android native sync bridge commands are absent.
- QR dependency/UI is absent.
- The old local worktree had server/UI source, but it was not preserved in local feature branches.
- This feature must be reimplemented or recovered.

Local worktree update: the Android server, Android bridge commands, Windows Tauri server/client commands, and Studio sync modal/storage are implemented. The server is started only while the sync panel is open. Transfers require user confirmation before local restore. The QR dependency/UI and automatic discovery are still absent.

Remaining work:

- Real Android + Windows hardware test.
- Firewall/router permission test.
- Same-Wi-Fi discovery test.
- Android WebView/native bridge test.
- Windows Tauri IPC test.
- Android background service behavior.
- Windows sleep/wake behavior.
- Server stop/restart.
- Server port conflict handling.
- Local IP change handling.
- QR URL validation.
- Pairing PIN/token.
- Unauthorized peer rejection.
- HTTPS/TLS decision.
- Conflict resolution:
  - Latest timestamp
  - Manual choose local/peer
  - Merge setlists
  - Merge rigs
  - Merge custom patches
- Backup size limits.
- Partial sync.
- Sync status/error UI.
- Retry/backoff.
- Add tests for server start, status, backup GET/POST, peer fetch/send, malformed JSON, unauthorized peer.

PR boundary:

- `feat: complete local cross-device sync`

### 5.2 Remaining owner decisions

Before cloud sync:

- Cloud account vs local Wi-Fi/QR.
- Account provider.
- Data privacy.
- Conflict resolution.
- Free/Pro entitlement.
- Sync limits.
- Backup encryption.
- QR pairing PIN.
- Local server security.

No cloud sync implementation should start until the owner chooses.

Resolved for this local implementation: use local Wi-Fi with PIN/token pairing; leave the manual packaged NVDA/TalkBack audit out; keep old sound active until a new patch is ready. The decisions above about cloud sync remain unanswered and do not block local transfer.

---

## 6. Remaining 20-item improvements

The following items are not complete:

- [ ] Full interactive first-run tour
- [ ] Complete missing asset recovery
- [ ] Complete global Undo/Redo FX
- [ ] Complete detailed patch load progress
- [ ] Complete full accessibility workflow
- [ ] Complete setlist lyric/cue countdown
- [ ] Complete cross-device hardware testing
- [ ] Cloud sync decision + implementation
- [ ] Full cross-device conflict resolution
- [ ] Full session timeline export
- [ ] Full health report export
- [ ] Full crash log export
- [ ] Full keyboard navigation audit
- [ ] Full screen-reader workflow audit
- [ ] Full color-blind-safe state audit

The following 20-item improvements are present, partial, or absent on current `main`:

- Live Gig Safety
- Automatic Gig Backup/Restore — present on current `main`, needs hardening
- Setlist next-song confidence preview
- Recent/Favorite Rig strip
- Smart Patch Search
- Patch/Rig "What Changed?" — absent from current `main`
- MIDI Learn visual confirmation
- MIDI mapping profiles
- Touch gesture customization
- Searchable quick reference
- Performance Health Dashboard
- Session Timeline
- Full Crash Recovery
- Accessibility settings — present on current `main`, full audit remains
- Setlist section timeline / next cue
- Local Wi-Fi/QR sync source — absent from current `main`

---

## 7. PR sequencing

Current `main` already contains direct commit `7884f9e` with no PR.

The old mixed worktree was not preserved in local feature branches. Future work must be reimplemented/recovered and split before PR creation.

Recommended PR sequence:

1. `feat: recover/rebuild global undo redo`
2. `feat: recover/rebuild what changed preview`
3. `feat: recover/rebuild local cross-device sync`
4. `feat: complete missing asset recovery`
5. `feat: global undo redo fx`
6. `feat: hardened automatic gig backup`
7. `feat: detailed patch load progress`
8. `feat: complete accessibility workflow`
9. `feat: setlist lyric cue timeline`
10. `feat: interactive first-run tour`
11. `feat: complete local cross-device sync`
12. `feat: complete cross-device hardware test`

The current source work may be grouped only if the PR is a single concern.

Do not create one PR for the entire current mixed diff.

---

## 8. Verification gates

For each PR:

```powershell
cd studio
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm audit --audit-level=high
cd ..
git diff --check
```

Additional gates:

```powershell
# UI / HUD / accessibility
cd studio
npx vitest run tests/b3-hud-workflow.test.js tests/b4-visual-design.test.js tests/b5-maintainability-char.test.js tests/pf1-hud-perf.test.js tests/no-orphaned-modules.test.js tests/security-csp-xss.test.js tests/a11y-shortcuts-dedup.test.js tests/docs-and-version-consistency.test.js
cd ..

# Android sync server
.\android\gradlew.bat -p android compileReleaseKotlin --no-daemon

# Windows sync server
cargo check --locked -p soundgig-tauri

# Full Android package
.\build-android.ps1

# Real hardware test
# Android + Windows on same Wi-Fi
# QR scan
# Start server
# Send gig
# Receive gig
# Reload
# Verify rig/setlist/FX/custom patch/media links
```

---

## 9. Owner decisions still required

- Cloud sync account/provider vs local Wi-Fi only.
- Cross-device conflict resolution:
  - Latest timestamp
  - Manual local/peer choose
  - Merge
- Local sync pairing security:
  - PIN
  - Token
  - No PIN
- Local server exposure:
  - Same Wi-Fi only
  - Any network
- Backup encryption:
  - No encryption
  - Local token
  - Full encryption
- Full accessibility target:
  - NVDA
  - TalkBack
  - Both
- Full first-run tour:
  - Interactive guided actions
  - Explanation-only tour
- Patch load progress:
  - Keep old sound active
  - Switch to loading placeholder
- Global Undo:
  - Restore native audio state
  - Restore UI/storage state only

---

## 10. Definition of done

No remaining item is complete until:

- One concern per PR.
- Focused regression test added.
- Full frontend tests pass.
- Relevant Android/Windows native checks pass.
- Real hardware test completed when hardware is involved.
- No gain/limiter/soft-clip changes.
- Patch & FX Sync Contract preserved.
- No RT allocation/lock/logging changes.
- `git diff --check` passes.
- PR description states changed behavior, evidence, tests, risks, and remaining work.
