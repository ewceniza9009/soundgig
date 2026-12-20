---
name: SoundGig Studio UI & Touch Invariants
description: Use for ANY frontend UI, HUD, CSS, SVG icon, workspace tab, or virtual keyboard / touch / Kaoss X/Y work in SoundGig Studio. Codifies the hardened v2.4.0 design tokens, icon system, CSS partial architecture, module boundaries, and Android tablet touch invariants.
---

# SoundGig Studio — UI, CSS & Touch Invariants (v2.4.0+)

Load this skill alongside `soundgig-implementation` whenever editing anything under `studio/src/components/**`, `studio/src/css/**`, `studio/src/utils/icons.js`, or `studio/tests/**`.

## 1. Visual System & Design Tokens

- **Direction:** **A + B-lite — Stage HUD with active-rig chip.** Keep live-critical controls (Active Sound, Active Rig chip `#hud-active-rig-chip`, Master Volume, `PANIC`, `TOOLS` with named active state) always visible and uncluttered; secondary controls (`MEM --`, `PRO`, Rig banks, Pad Ducker, ARP, TAP, REC, theme toggle) live inside the collapsible Stage Tools drawer.
- **Semantic tokens live in `studio/src/css/theme.css`:**
  - Always use `--hud-gap`, `--hud-gap-compact`, `--panel-gap`, `--control-radius`, `--focus-ring-width`, `--focus-ring-color`, `--stage-amber` (`#f59e0b`), `--danger-red`, and `--selected-*` rather than raw hardcoded colors.
  - **Sunlight Light Mode (`[data-theme="light"]` in `theme.css` + `light-app.css`):** Keep muted/secondary text darkened (`--text-muted: #525a6e`, `--text-secondary: #334155`) for WCAG AA outdoor contrast and keep `:focus-visible` outlines crisp in both themes.
- **No OS emojis in UI chrome:**
  - Always use the unified stroke SVG icon library in `studio/src/utils/icons.js` (`sgIcon(name, size)` and `setSvgIconIfChanged(...)`).
  - Never introduce raw OS emojis (`🎹`, `🥁`, `⚡`, `🔥`, etc.) in buttons, tabs, modals, or `COMBI_PRESETS` names. Native `<option>` elements cannot render inline SVGs — use clean plain text inside `<option>` and render `sgIcon(...)` in surrounding cards/labels.

## 2. Module Boundaries & CSS Partial Architecture

Reference: `docs/ui-module-boundaries.md`.

- **Keep static catalogs and pure helpers separated from stateful DOM views:**
  - `studio/src/components/hud/hud-preset-catalog.js` owns HUD performance preset & layer soundbank catalog data (delegated from `gig-hud.js`).
  - `studio/src/components/multilayer/multilayer-helpers.js` owns pure formatting, FX/pad option HTML builders, `isPadTimbre`, and `captureLayerScene` (imported/re-exported by `multi-layer-ui.js`).
  - Do **not** refactor large working audio/host monoliths (`crates/soundgig-desktop/src/main.rs`, `multi-layer-engine.js`, `native-pcm-engine.js`, `triton.css`) purely for line count without a concrete defect or owner request.
- **Workstation CSS partials (`studio/src/css/workstation.css`):**
  - `workstation.css` is an ordered 8-partial `@import` entry stylesheet preserving exact cascade order:
    1. `workstation-hud.css`
    2. `workstation-popovers.css`
    3. `workstation-responsive-chords.css`
    4. `workstation-modals.css`
    5. `workstation-views.css`
    6. `workstation-grooves.css`
    7. `workstation-demo-theory.css`
    8. `workstation-system.css`
  - Add new styles to the matching responsibility partial — never reorder the `@import` sequence casually.
- **Module graph reachability:** Every JS file under `studio/src/` must be reachable from `studio/src/app.js` or `studio/src/shims/desktop-stubs.js` (enforced by `studio/tests/no-orphaned-modules.test.js`).
- **Per-patch Saved FX Settings workflow (`studio/src/storage/fx-patch-memory.js`, `studio/src/components/fx-rack-ui.js`, `studio/src/css/fx-rack.css`):** Keep saved settings strictly scoped to the active patch key (`SAVE NEW`, `UPDATE SAVED`, `RENAME`, `LOAD`, `KEEP/UNKEEP`, confirmed `DELETE`), collapse/re-render cleanly on patch switches, guard async modals against mid-modal patch changes (`controller.key === targetKey`), and wrap program switches (`applyIfxMfx`, `applyM1Program`, `applyYamahaEosProgram`, `applyUserBankProgram`, custom patch loads) in `beginProgramFxUpdate()` / `endProgramFxUpdate()` with `onPresetChangeCallback()` sync.
- **Single bridge gateway:** UI components must never reference `window.__TAURI__` directly (enforced by `studio/tests/security-csp-xss.test.js`). Route native calls through audio engines or `studio/src/audio/rust-native-bridge.js`.

## 3. Multi-Touch Keybed, Kaoss X/Y & Android Ergonomics

Hard-won invariants from Xiaomi Pad 6 tablet testing (`virtual-keyboard.js`, `xy-pad-ui.js`, `keyboard.css`):

1. **Kaoss X/Y Pad & Side Wheels isolation:**
   - `getKeyFromPoint(x, y)` in `virtual-keyboard.js` **must** reject points inside active control bays (`_isPointInsideControlBay(x, y)`) **and** outside `#piano-roll-container`'s visible bounding rect so horizontally scrolled keys sitting behind `#xy-pad-mount` or `#side-wheels-bay` can never fire.
   - `triggerPointerMove(id, clientX, clientY)` **must** return immediately if `!this.activeTouches.get(id)` — a finger that started on the X/Y Pad or Side Wheels must never trigger a piano key while dragging, even when another hand holds a chord (`activeTouches.size > 0`).
   - `toggleXyPad()` and `toggleSideWheels()` **must** call `this._markGeomDirty?.()` so cached key rects refresh immediately.
   - `xy-pad-ui.js` stops propagation of touch/pointer/mouse events on its container (`#xy-pad-mount`) and cleans them up in `destroy()`.
2. **Keyboard HUD bar ergonomics:**
   - The redundant mini `.wheel-bay` (`PITCH / MOD / AIR`) is removed — use the large toggleable `WHEELS` panel (`#hud-wheels-btn` → `#side-wheels-bay`).
   - Velocity Curve (`.velocity-curve-unit`: `LIN / PUNCH / SOFT`) is hidden on Android via `html.sg-android-native .velocity-curve-unit { display: none !important; }`.
   - `PANIC` stays pinned (`position: sticky; right: 0`) in `.keyboard-controls-bar`, with `#hud-panic-btn` as the mobile non-MAIN tab fallback.
3. **Android soft-keyboard safety:**
   - Patch search uses the top-anchored `visualViewport`-aware Patch Search Sheet (`#triton-search-sheet`) with 1-tap category chips so Android's soft keyboard never crushes search results.
   - `shortcuts-modal.css` must stay linked in `studio/index.html` so `.sr-only` / `#sg-a11y-live-region` announcements stay visually hidden.
4. **Coarse-pointer touch targets & floating pill docking:**
   - Preserve `::after` expanded hit targets on compact HUD chips/buttons for touchscreens.
   - Keep `.floating-license-pill` docked bottom-right (`top: auto; bottom: 6px; right: 8px;`) and reset stale `saved.top < 96` positions so it never overlaps the top HUD or Stage Tools drawer.
5. **Layout stability (zero shifting & zero click bleed):**
   - Any dynamic readout inside a HUD bar or toolbar (e.g., `#hud-chord-live`, BPM, RAM, latency, counters, active labels) **must** lock its width (`width`, `min-width`, `max-width`, `flex: 0 0 <w>`, `white-space: nowrap`, `overflow: hidden`, `text-overflow: ellipsis`, `font-variant-numeric: tabular-nums`) so live updates never shift adjacent buttons.
   - Closed/hidden modal backdrops **must** set `visibility: hidden` and `.backdrop:not(.open) * { pointer-events: none !important; }` so no child `pointer-events: auto` rule can intercept clicks over the workspace.
   - Never introduce wrapping/overlapping labels in modal headers; put utility controls in a dedicated grid/flex bar with `min-width: 0` and clean mobile stacking.

## 4. Required UI Verification Tests

Whenever touching Studio UI, HUD, CSS, or keyboard code, run:

```powershell
cd studio
npm run lint
npm run typecheck
npx vitest run tests/b3-hud-workflow.test.js tests/b4-visual-design.test.js tests/b5-maintainability-char.test.js tests/pf1-hud-perf.test.js tests/no-orphaned-modules.test.js tests/security-csp-xss.test.js tests/a11y-shortcuts-dedup.test.js tests/docs-and-version-consistency.test.js
npm run build
cd ..
```
