# SoundGig Studio Accessibility Evidence (A-2)

**Target:** SoundGig Studio `v2.3.2` (`studio/src/`)
**Review scope:** Source and automated-test inspection only. NVDA, TalkBack, Windows hardware, and Android phone/tablet behavior were not manually tested in this review.
**Standards considered:** WCAG 2.1 AA, including Keyboard Operability (2.1.1), No Keyboard Trap (2.1.2), Focus Visible (2.4.7), Name/Role/Value (4.1.2), Status Messages (4.1.3), contrast (1.4.3), and 48 dp touch targets.

## Evidence status

| Action or surface | Source evidence | Automated evidence | Manual status |
|---|---|---|---|
| Select a Triton sound | Native buttons expose accessible program names and pressed state. A roving tab stop supports Arrow keys and Home/End; explicit Enter/Space handling selects the focused sound once. Cells have a focus-visible outline, 48 CSS-pixel minimum touch targets on coarse pointers, and a polite “Sound selected” status. | `studio/tests/a11y-shortcuts-dedup.test.js` guards the source contract and CSS declarations. | Requires browser verification with keyboard and screen reader; verify target size on Android devices. |
| Recall a rig bank/slot | Bank and slot controls expose labels and pressed state; recall updates those states and calls `announceStatus`. | Source reviewed; no end-to-end UI test verifies spoken output. | Requires NVDA and TalkBack verification. |
| Change master volume | The range control has a name, min/max/current value; its adjacent percentage readout updates on input. | Source reviewed; no test verifies actual screen-reader speech. | Requires keyboard, NVDA, and TalkBack verification. |
| Panic / silence notes | The panic button has an accessible name; panic clears notes and now announces “All notes released”. The virtual-keyboard Escape path also announces release. | Source guard covers presence of the status announcement, not audio output or AT speech. | Requires NVDA and TalkBack verification. |
| Keyboard shortcuts | The shortcut modal and README list the melody and DAW key maps, and existing focus/dialog controls are visible in source. | `studio/tests/a11y-shortcuts-dedup.test.js` checks modal/source contracts and README parity. | Requires full keyboard-only use in the packaged app. |

These are source-level findings, not claims that assistive technology announces
the controls as expected.

## Screen-reader verification still required

| Host | Status |
|---|---|
| Windows 10/11, Tauri WebView2, NVDA | Not manually tested. Verify program selection, rig recall, volume changes, panic, focus order, and dialog open/close. |
| Android 8+, packaged app, TalkBack on phone | Not manually tested. Verify touch exploration, native range control behavior, and live announcements. |
| Android 8+, packaged app, TalkBack on tablet | Not manually tested. Repeat the phone checks in portrait and landscape, including external USB/OTG MIDI and touch operation. |

## Visual and touch checks

### Dark Studio Mode

Theme and focus styles exist in the source CSS. Contrast ratios and real display
readability were not recalculated or manually checked in this review.

### Sunlight Light Mode

Light-theme styles exist in the source CSS. Contrast ratios and real display
readability were not recalculated or manually checked in this review.

### 48 dp touch targets

The source contains target-size rules for several touch controls, but this
review did not measure rendered CSS sizes or device-independent pixels on
hardware. Verify primary controls on Android phones and tablets; compact desktop
controls are not evidence of touch-target compliance.

## Automated coverage

Run the source-level accessibility and shortcut checks with:

```powershell
cd studio
npx vitest run tests/a11y-shortcuts-dedup.test.js
```

This test does not run NVDA/TalkBack, validate platform-specific speech, or
measure rendered target sizes and contrast.
