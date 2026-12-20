# SoundGig Studio Accessibility Evidence (A-2)

**Target:** SoundGig Studio `v2.3.4` packaged build (post-B3 merge; current repo baseline is post-`v2.7.1` — re-run manual matrices on the latest release-signed packaged builds before marking rows Pass)

**Source commit:** `103626f0b1697e5a41163dd9865f5fde92b1a51d`

**Release version:** `v2.3.4` (Android `versionCode = 20304`)

**Audit date:** 2026-12-01

**Status:** Manual NVDA and TalkBack verification matrices are **cancelled by owner decision** (not planned for implementation). Automated source-contract tests (`studio/tests/a11y-shortcuts-dedup.test.js`) remain active.

**Review scope:** Source and automated-test inspection, plus archived manual verification matrices. NVDA, TalkBack, Windows packaged-build behavior, and Android phone/tablet behavior have **not** been manually run.

**Standards considered:** WCAG 2.1 AA, plus selected WCAG 2.2 AA criteria: Keyboard Operability (2.1.1), No Keyboard Trap (2.1.2), Focus Visible (2.4.7), Focus Not Obscured (2.4.11), Name/Role/Value (4.1.2), Status Messages (4.1.3), contrast (1.4.3), Target Size (2.5.8), Dragging Movements (2.5.7), and 48 dp touch targets.

---

## Build identity

Use these exact packaged assets for manual verification. Do not substitute a development build.

| Asset | SHA-256 | Notes |
|---|---|---|
| `dist-apk-test/SoundGig-Studio-v2.3.4-B3-UX-test.apk` | `6e642b9e1f5c43303ccdee4c5125b4d74f1aaf15255d9d176cf9df7fa364b7d2` | Local release-signed Android test APK (`1916.77 MB`, post-B3) |
| Windows `v2.3.4` packaged setup/portable (`dist-windows-test/` or installed `v2.3.4`) | _Record exact SHA-256 when tested_ | Packaged Windows build (not dev server) |

The Android APK is release-signed with certificate SHA-256:

```text
ffe74061e9c9f35a638c04d5506575c87d0495440bb03a5502609e0284b1d05e
```

---

## Evidence status

Source and automated evidence are recorded below. Manual status remains `Not run` until the packaged-build matrices are completed.

| Action or surface | Source evidence | Automated evidence | Manual status |
|---|---|---|---|
| Select a Triton sound | Native buttons expose accessible program names and pressed state. A roving tab stop supports Arrow keys and Home/End; explicit Enter/Space handling selects the focused sound once. Cells have a focus-visible outline, 48 CSS-pixel minimum touch targets on coarse pointers, and a polite “Sound selected” status. | `studio/tests/a11y-shortcuts-dedup.test.js` guards the source contract and CSS declarations. | Not run in packaged NVDA/TalkBack builds. |
| Recall a rig bank/slot | Bank and slot controls expose labels and pressed state; recall updates those states and calls `announceStatus`. | Source reviewed; no end-to-end UI test verifies spoken output. | Not run in packaged NVDA/TalkBack builds. |
| Change master volume | The range control has a name, min/max/current value; its adjacent percentage readout updates on input. | Source reviewed; no test verifies actual screen-reader speech. | Not run in packaged NVDA/TalkBack builds. |
| Panic / silence notes | The panic button has an accessible name; panic clears notes and announces “All notes released”. The virtual-keyboard Escape path also announces release. | Source guard covers presence of the status announcement, not audio output or AT speech. | Not run in packaged NVDA/TalkBack builds. |
| Keyboard shortcuts | The shortcut modal and README list the melody and DAW key maps, and existing focus/dialog controls are visible in source. | `studio/tests/a11y-shortcuts-dedup.test.js` checks modal/source contracts and README parity. | Not run as full keyboard-only packaged flow. |
| Android hidden shortcut button | The `?` shortcut button is hidden on Android while the shortcut handler remains intact. | Source reviewed and covered by shortcut tests. | Not run with TalkBack touch exploration; confirm it is not exposed as a touch target. |

These are source-level findings, not claims that assistive technology announces the controls as expected.

---

## Windows NVDA verification matrix

Test the packaged Windows setup build or the extracted portable build with the exact hash above. Development mode is not sufficient.

Record:

- NVDA version,
- Windows build,
- app asset hash,
- pass/fail per flow,
- exact spoken output when something is wrong.

| # | Flow | Expected pass condition | Status | Notes |
|---:|---|---|---|---|
| 1 | Launch app | App opens to the workstation with no blocking dialog or invisible focus trap. | Not run | |
| 2 | Navigate HUD with keyboard only | Focus order is logical and the focused control is visible. | Not run | |
| 3 | Select a Triton sound | Sound name and pressed state are announced; selection announcement is heard. | Not run | |
| 4 | Change master volume | Slider name, value, and updated percentage are announced. | Not run | |
| 5 | Recall a rig bank/slot | Bank/slot labels and pressed state are announced; recall status is heard. | Not run | |
| 6 | Trigger Panic | Panic button is announced; “All notes released” status is heard. | Not run | |
| 7 | Open and close keyboard shortcuts modal | Dialog is announced; focus enters and returns predictably. | Not run | |
| 8 | Play notes through the virtual keyboard | Keys are reachable and announced with usable names. | Not run | |
| 9 | Move between workspace tabs | Active tab state is announced and focus remains visible. | Not run | |
| 10 | Hidden/non-actionable focus check | Focus never enters hidden or non-actionable elements. | Not run | |

Checklist:

- [ ] Install/confirm NVDA on Windows.
- [ ] Verify the setup or portable asset hash.
- [ ] Run flows 1–10.
- [ ] Record exact spoken failures.
- [ ] Mark each flow `Pass`, `Fail`, or `Blocked`.
- [ ] Attach notes/evidence to this audit before changing code.

---

## Android TalkBack verification matrix

Test the release-signed APK on the owner’s Xiaomi tablet and, if available, one additional Android device. Do not use a debug build.

Record:

- device model,
- Android/HyperOS build,
- TalkBack version,
- APK hash,
- pass/fail per flow,
- exact spoken output when something is wrong.

| # | Flow | Expected pass condition | Status | Notes |
|---:|---|---|---|---|
| 1 | Touch-explore HUD | Primary controls are discoverable with clear names. | Not run | |
| 2 | Hidden `?` shortcut button | The hidden Android shortcut button is not exposed as a TalkBack target. | Not run | |
| 3 | Select a sound | Sound controls are announced and selectable by TalkBack gesture. | Not run | |
| 4 | Change volume | Volume control name and current value are announced. | Not run | |
| 5 | Recall a rig | Rig bank/slot names and state are announced. | Not run | |
| 6 | Trigger Panic | Panic is discoverable and the release status is heard. | Not run | |
| 7 | Open dialogs/drawers | Dialog/drawer state, focus, and close action are announced. | Not run | |
| 8 | Play virtual keys | Keys are reachable and announced with usable names. | Not run | |
| 9 | Portrait and landscape | Flows 1–8 remain usable in both orientations on tablet. | Not run | |
| 10 | Bluetooth route active | Repeat core status/volume checks with Bluetooth audio active. | Not run | |
| 11 | USB/OTG MIDI if available | MIDI-connected play remains controllable and status stays readable. | Not run | |

Checklist:

- [ ] Verify the APK hash.
- [ ] Confirm TalkBack version and device/OS build.
- [ ] Run flows 1–11 on Xiaomi tablet.
- [ ] Repeat core flows on a second device if available.
- [ ] Record exact spoken failures.
- [ ] Mark each flow `Pass`, `Fail`, or `Blocked`.
- [ ] Attach notes/evidence to this audit before changing code.

---

## Visual and touch checks

Do this in both dark and sunlight modes. If no measurement tool is available, record visual judgment honestly as manual observation, not as a computed contrast ratio.

| Check | Dark Studio Mode | Sunlight Light Mode | Notes |
|---|---|---|---|
| Primary HUD text readability | Not run | Not run | Record manual observation or computed ratio. |
| Selected/unselected state contrast | Not run | Not run | Include rig slots and tool states. |
| Focus outline visibility | Not run | Not run | Focus must not be obscured by drawers/overlays. |
| Status message readability | Not run | Not run | Include announcements and telemetry pills. |
| 48 dp primary touch targets on Android | Not run | Not run | Measure on device where possible. |
| Coarse-pointer usability of compact controls | Not run | Not run | Record any control that is too small or ambiguous. |

Checklist:

- [ ] Check dark mode.
- [ ] Check sunlight mode.
- [ ] Check Android touch targets.
- [ ] Check focus visibility and focus obscuring.
- [ ] Record observations before making visual changes.

---

## Automated coverage

Run the source-level accessibility and shortcut checks with:

```powershell
cd studio
npx vitest run tests/a11y-shortcuts-dedup.test.js
```

Last local run on 2026-12-01: **11/11 passed**.

Run the B3 HUD workflow and accessibility-label checks with:

```powershell
cd studio
npx vitest run tests/b3-hud-workflow.test.js
```

Last local run on 2026-12-01: **4/4 passed**.

Run the documentation/version/link check with:

```powershell
cd studio
npx vitest run tests/docs-and-version-consistency.test.js
```

Last local run on 2026-12-01: **5/5 passed**.

These tests do not run NVDA/TalkBack, validate platform-specific speech, or measure rendered target sizes and contrast.

---

## Evidence rules

- `Not run` means no packaged-build manual evidence exists yet.
- `Pass` requires the exact packaged asset and a recorded host/device/screen-reader version.
- `Fail` requires reproduction steps and the exact spoken output or observed behavior.
- `Blocked` requires the reason the test could not be completed.
- Fix only confirmed issues. Do not redesign the interface from assumption.
