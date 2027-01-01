import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");
const themeCss = fs.readFileSync(path.join(STUDIO_SRC, "css/theme.css"), "utf8");
function readCssWithImports(fullPath) {
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

const workstationCss = readCssWithImports(
  path.join(STUDIO_SRC, "css/workstation.css"),
);
const lightAppCss = fs.readFileSync(
  path.join(STUDIO_SRC, "css/light-app.css"),
  "utf8",
);
const appJs = fs.readFileSync(path.join(STUDIO_SRC, "app.js"), "utf8");
const studioHtml = fs.readFileSync(path.resolve(STUDIO_SRC, "../index.html"), "utf8");

describe("B4 Visual Design Tokens, Contrast & Non-Overlap Guards", () => {
  it("V-3: defines stage HUD design tokens for both Dark Studio and Sunlight Light modes", () => {
    const requiredTokens = [
      "--hud-gap:",
      "--hud-gap-compact:",
      "--panel-gap:",
      "--control-radius:",
      "--focus-ring-width:",
      "--focus-ring-color:",
      "--stage-amber:",
      "--stage-amber-bg:",
      "--stage-amber-border:",
      "--danger-red:",
      "--danger-red-bg:",
      "--danger-red-border:",
      "--selected-bg:",
      "--selected-border:",
      "--selected-text:",
    ];
    for (const token of requiredTokens) {
      expect(themeCss).toContain(token);
    }

    // Sunlight Light Mode overrides muted/secondary text and semantic tokens for WCAG AA readability
    expect(themeCss).toMatch(/\[data-theme="light"\][\s\S]*--text-muted:\s*#525a6e/);
    expect(themeCss).toMatch(/\[data-theme="light"\][\s\S]*--focus-ring-color:\s*#c2410c/);
    expect(lightAppCss).toContain("var(--stage-amber");
    expect(lightAppCss).toContain("var(--danger-red");
  });

  it("V-4: enforces high-contrast focus-visible outlines and search input text selection", () => {
    expect(themeCss).toContain(
      "outline: var(--focus-ring-width, 2px) solid var(--focus-ring-color, #ff8a65);",
    );
    expect(themeCss).toContain('input[type="search"]');
  });

  it("V-4 / V-5: docks floating license pill away from the top HUD and Stage Tools drawer", () => {
    expect(workstationCss).toMatch(
      /\.floating-license-pill\s*\{[\s\S]*?top:\s*6px;[\s\S]*?bottom:\s*auto;/,
    );
    expect(appJs).toContain("if (saved.top > 120)");
  });

  it("V-5 / V-6: keeps the floating license pill, moves RAM/ECO to License modal, and hides redundant Android controls", () => {
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    const licenseSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/license-modal.js"),
      "utf8",
    );
    expect(hudSrc).not.toContain('id="hud-mem-logger"');
    expect(hudSrc).not.toContain('id="hud-battery-saver-btn"');
    expect(hudSrc).toContain('id="hud-latency-pill"');
    expect(licenseSrc).toContain('id="hud-mem-logger"');
    expect(licenseSrc).toContain('id="license-battery-saver-btn"');
    expect(workstationCss).toMatch(/\.license-modal-backdrop:not\(\.open\)\s*\*\s*\{\s*pointer-events:\s*none\s*!important;/);
    expect(workstationCss).toMatch(/\.license-modal-backdrop\s*\{[\s\S]*visibility:\s*hidden;/);
    expect(hudSrc).not.toContain('id="hud-license-btn"');
    expect(studioHtml).toContain('id="floating-license-btn"');
    expect(workstationCss).toMatch(
      /html\.sg-android-native\s+#btn-toggle-fullscreen\s*\{\s*display:\s*none\s*!important;/,
    );
    expect(workstationCss).not.toContain(".ws-tabs-buttons .hud-mem-logger");
    expect(workstationCss).toContain(".hud-active-rig-chip::after");
    expect(workstationCss).toContain(".hud-panic-fallback::after");
    expect(workstationCss).toContain(".triton-search-trigger::after");
  });

  it("V-7: workspace tabs are a labelled, icon-bearing segmented control", () => {
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    for (const view of [
      "triton",
      "combi",
      "split",
      "fx",
      "chords",
      "grooves",
      "demo",
      "player",
    ]) {
      expect(hudSrc).toContain(`data-view="${view}"`);
    }
    expect(hudSrc).toContain('class="ws-tab-label"');
    expect(hudSrc).toMatch(/\$\{sgIcon\("(synth|layers|split|sliders|music|drum|play|headphones)"/);
    expect(workstationCss).toContain(".ws-tabs-buttons .ws-tab-btn.active");
    expect(workstationCss).toContain(".ws-tabs-buttons .ws-tab-btn:focus-visible");
    expect(lightAppCss).toContain(
      '[data-theme="light"] .ws-tabs-buttons .ws-tab-btn.active',
    );
    expect(lightAppCss).not.toContain("EXCLUDED from light theme");
  });

  it("V-8: Sunlight Light keeps shells, search fields and dialogs light", () => {
    expect(themeCss).toMatch(
      /\[data-theme="light"\] #app-root[\s\S]*background:\s*radial-gradient/,
    );
    expect(themeCss).toMatch(
      /\[data-theme="light"\] input\[type="text"\]:focus[\s\S]*background:\s*#ffffff/,
    );
    expect(lightAppCss).toContain('[data-theme="light"] .license-dialog');
    expect(lightAppCss).toContain(
      '[data-theme="light"] .triton-search-sheet-panel',
    );
    expect(lightAppCss).toContain('[data-theme="light"] .fx-rack-strip');
    expect(lightAppCss).toContain(
      '[data-theme="light"] .fx-history[open] .fx-history-list',
    );
    expect(lightAppCss).toContain('[data-theme="light"] .triton-mode-btn.active');
    expect(lightAppCss).toContain('[data-theme="light"] .theory-lesson-card');
    expect(lightAppCss).toContain('[data-theme="light"] .transpose-hud-unit');
    expect(lightAppCss).toContain('[data-theme="light"] .pad-num');
    expect(lightAppCss).toContain('[data-theme="light"] .split-master-area');
    expect(lightAppCss).toContain('[data-theme="light"] .knob-value');
    expect(lightAppCss).toContain('[data-theme="light"] .logger-modal-content');
    expect(themeCss).toContain('[data-theme="light"] select option');
    expect(lightAppCss).toContain('[data-theme="light"] .patch-browser-locked');
    const groovesCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-grooves.css"),
      "utf8",
    );
    expect(groovesCss).not.toMatch(
      /body\.stage-sunlight-mode\s*\{[^}]*background:\s*#252b3b/,
    );
  });

  it("V-9: Sunlight Light keeps theory deck cards and labels readable in every module", () => {
    const theoryCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-demo-theory.css"),
      "utf8",
    );
    const moduleSelectors = [
      // Module 3: progression banner + "Iconic Songs" list
      ".magic-progression-banner",
      ".prog-step",
      ".prog-step .step-desc",
      ".prog-arrow",
      ".famous-songs-list",
      // Module 4: pro mindset cards
      ".pro-mindset-card",
      ".mindset-title",
      ".mindset-p",
      ".nashville-example-box",
      ".pedal-rule-box",
      // Modules 5 & 10: chord cards, badges, note chips
      ".theory-chord-card",
      ".chord-title",
      ".chord-name",
      ".chord-badge",
      ".chord-formula",
      ".color-notes",
      ".chord-mini-btn",
      // Modules 6 & 11: scale formula box + note chips
      ".pentatonic-formula-box",
      ".penta-title",
      ".penta-degree",
      ".penta-note",
      ".penta-note.penta-blue-note",
      ".penta-note-sub",
      ".penta-why",
    ];
    for (const selector of moduleSelectors) {
      expect(theoryCss).toContain(selector);
      expect(lightAppCss).toContain(`[data-theme="light"] ${selector}`);
    }

    // Text that used to be pale-on-white must now use an AA-safe dark color.
    expect(lightAppCss).toMatch(
      /\[data-theme="light"\] \.famous-songs-list[\s\S]*?color:\s*#334155\s*!important/,
    );
    expect(lightAppCss).toMatch(
      /\[data-theme="light"\] \.chord-title[\s\S]*?color:\s*#0f172a\s*!important/,
    );
    expect(lightAppCss).toMatch(
      /\[data-theme="light"\] \.penta-degree[\s\S]*?color:\s*#475569\s*!important/,
    );

    // Inline accents on formula parts need light-theme compensation too.
    for (const inline of ["#f59e0b", "#00e5ff", "#10b981"]) {
      expect(lightAppCss).toContain(`.f-part[style*="color:${inline}"]`);
    }
  });

  it("V-10: HUD compact toggle, FX preset browser and curve editor are wired", () => {
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    const fxSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/fx-rack-ui.js"),
      "utf8",
    );
    const keyboardSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/virtual-keyboard.js"),
      "utf8",
    );
    const latencySrc = fs.readFileSync(
      path.join(STUDIO_SRC, "audio/latency-meter.js"),
      "utf8",
    );
    const keyboardCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/keyboard.css"),
      "utf8",
    );

    // TOOLS is the single drawer control; no redundant COMPACT clone.
    expect(hudSrc).toContain('id="btn-hud-toggle-tools"');
    expect(hudSrc).not.toContain("btn-hud-tools-compact");
    expect(hudSrc).not.toContain("toolsCompact");
    expect(hudSrc).toContain("getCompactSummary");
    expect(latencySrc).toContain("getCompactSummary()");

    // FX preset browser loads a factory preset through applyPreset().
    expect(fxSrc).toContain('id="fx-preset-browser"');
    expect(fxSrc).toContain("applyPreset(name)");

    // Curve editor is reachable from the preview and the CUSTOM option.
    expect(keyboardSrc).toContain('id="hud-curve-preview"');
    expect(keyboardSrc).toContain('value="custom"');
    expect(keyboardSrc).toContain("_openCurveEditor");
    expect(keyboardCss).toContain(".curve-editor-pop");
  });

  it("V-10: enforces standardized button/pill/label tokens, Android coarse-pointer touch targets, and de-glowed chrome", () => {
    const controlsCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/studio-controls.css"),
      "utf8",
    );
    for (const token of [
      "--btn-h-xs:",
      "--btn-h-sm:",
      "--btn-h-md:",
      "--btn-h-lg:",
      "--pill-h:",
      "--label-fs-xs:",
      "--label-fs-sm:",
      "--label-fs-title:",
    ]) {
      expect(themeCss).toContain(token);
    }

    const controlsIdx = studioHtml.indexOf("/src/css/studio-controls.css");
    const lightIdx = studioHtml.indexOf("/src/css/light-app.css");
    expect(controlsIdx).toBeGreaterThan(-1);
    expect(lightIdx).toBeGreaterThan(controlsIdx);

    expect(controlsCss).toContain("touch-action: manipulation;");
    expect(controlsCss).toContain("@media (pointer: coarse)");
    expect(controlsCss).toContain(".ws-tab-btn.active");
    expect(controlsCss).toContain(".triton-bank-card.active");
    expect(controlsCss).toContain(".floating-license-pill");
    expect(controlsCss).toContain("box-shadow: none;");
    expect(controlsCss).toContain("text-shadow: none;");

    const hudCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-hud.css"),
      "utf8",
    );
    expect(hudCss).not.toMatch(/\.floating-license-pill\.(pro|trial|expired|demo)[^}]*0 0 10px/);
  });

  it("V-11: anchors STAGE | PERFORM | EDIT header, adds 8-layer paging & collapsible pad keys, and prevents section button shifting", () => {
    const mlSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/multi-layer-ui.js"),
      "utf8",
    );
    const controlsCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/studio-controls.css"),
      "utf8",
    );
    const stageCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/triton-stage-console.css"),
      "utf8",
    );

    expect(mlSrc).not.toContain('combi-header-stage-compact');
    expect(mlSrc).toContain('role="tablist" aria-label="Combi view mode"');
    expect(mlSrc).toContain('class="combi-header-actions"');
    expect(mlSrc).toContain('.slice(pageStart, pageStart + 4)');
    expect(mlSrc).toContain('id="stage-pad-keys-toggle"');
    expect(mlSrc).toContain('classList.toggle("collapsed"');
    expect(mlSrc).not.toContain(": PLAYING`");
    expect(mlSrc).not.toContain(": UP NEXT`");

    expect(controlsCss).toMatch(/\.combi-view-mode-toggle\s*\{[^}]*height:\s*30px;/);
    expect(controlsCss).toMatch(/\.view-mode-btn\s*\{[^}]*height:\s*24px;/);
    expect(stageCss).toContain(".stage-pad-keys-bar.collapsed");
    expect(stageCss).toMatch(/\.stage-section-btn\s*\{[^}]*min-width:\s*66px;/);
  });

  it("V-12: bans colored outer glow halos on all non-LED UI chrome across all Studio stylesheets", () => {
    const cssDir = path.join(STUDIO_SRC, "css");
    const files = fs
      .readdirSync(cssDir)
      .filter((f) => f.endsWith(".css"))
      .sort();

    const splitTopLevelCommas = (str) => {
      const parts = [];
      let depth = 0;
      let cur = "";
      for (const ch of str) {
        if (ch === "(") depth++;
        else if (ch === ")") depth--;
        if (ch === "," && depth === 0) {
          parts.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) parts.push(cur.trim());
      return parts;
    };

    const isNeutralColor = (token) => {
      const t = token.toLowerCase().replace(/\s+/g, "");
      if (!t) return true;
      if (/^#(?:fff|ffffff|000|000000|f1f5f9)$/.test(t)) return true;
      if (/^rgba?\((?:0,0,0|255,255,255|15,23,42|15,19,28|241,245,249)(?:,[\d.]+)?\)$/.test(t)) {
        return true;
      }
      if (/^var\(--(?:shadow|milled|bevel|oled|border)-/.test(t)) return true;
      return false;
    };

    const isAllowedGlowSelector = (sel) =>
      /(\.rec-dot|\.pill-dot|\.pedal-led|\.clock-led|\.duck-led|\.arp-led|\.xy-led|\.tools-active-dot|\.latency-dot|\.midi-indicator|\.midi-out-status\.has-output::before|\.hud-eco-pill-btn\.active::after|\.strip-sig-led\.active|\.strip-adv-dot|\.version-dot|\.groove-step-led\.active|\.groove-pad-light|\.drum-pad-led|\.pad-light|\.dev-power-btn\.active::before|\.split-status-badge\.on::before|\.status-indicator-dot|\.stage-meter-fill|\.media-meter-peak|\.white-key\.active|\.black-key\.active|\.piano-key\.scale-note|\.white-key\.tutor-target-key|\.black-key\.tutor-target-key|\.white-key\.tutor-held-key|\.black-key\.tutor-held-key|\.xy-touch-puck)/.test(
        sel,
      );

    const hasColoredBlur = (prop, val) => {
      const clean = val.replace(/!important/gi, "").trim();
      if (/^none$/i.test(clean)) return false;
      if (/^text-shadow$/i.test(prop)) {
        const colorMatch = clean.match(/(#[0-9a-f]{3,8}|rgba?\([^)]+\)|currentColor|var\([^)]+\))/i);
        if (!colorMatch) return false;
        return !isNeutralColor(colorMatch[1]);
      }
      if (/^filter$/i.test(prop)) {
        const dsList = clean.match(/drop-shadow\(([^)]+)\)/gi);
        if (!dsList) return false;
        return dsList.some((ds) => {
          const inner = ds.replace(/^drop-shadow\(|\)$/gi, "");
          const colorMatch = inner.match(/(#[0-9a-f]{3,8}|rgba?\([^)]+\)|currentColor|var\([^)]+\))/i);
          if (!colorMatch) return false;
          return !isNeutralColor(colorMatch[1]);
        });
      }
      for (const layer of splitTopLevelCommas(clean)) {
        if (/^var\(--(?:shadow|milled|bevel|oled|border)-/i.test(layer.trim())) continue;
        const colorMatch = layer.match(/(#[0-9a-f]{3,8}|rgba?\([^)]+\)|currentColor|var\([^)]+\))/i);
        if (!colorMatch) continue;
        const color = colorMatch[1];
        if (isNeutralColor(color)) continue;
        const noColor = layer.replace(color, "").replace(/\binset\b/gi, "").trim();
        const nums = noColor.match(/-?[\d.]+(?:px|rem|em)?/g) || [];
        const blur = nums.length >= 3 ? parseFloat(nums[2]) : 0;
        if (blur > 0) return true;
      }
      return false;
    };

    const violations = [];
    for (const fname of files) {
      const raw = fs.readFileSync(path.join(cssDir, fname), "utf8");
      const lines = raw.split(/\r?\n/);
      const selStack = [];
      for (let i = 0; i < lines.length; i++) {
        const tr = lines[i].trim();
        if (tr.startsWith("/*")) continue;
        if (tr.includes("{")) {
          const before = tr.split("{")[0].trim();
          selStack.push(before || (i > 0 ? lines[i - 1].trim() : ""));
        }
        const m = tr.match(/^(box-shadow|text-shadow|filter)\s*:\s*([^;]+)/i);
        if (m && hasColoredBlur(m[1], m[2])) {
          const sel = selStack.filter((s) => !/^@/.test(s)).join(" | ");
          if (!isAllowedGlowSelector(sel)) {
            violations.push(`${fname}:${i + 1} [${sel}]: ${tr}`);
          }
        }
        if (tr.includes("}") && selStack.length) selStack.pop();
      }
    }

    expect(violations).toEqual([]);

    const demoCss = fs.readFileSync(
      path.join(cssDir, "workstation-demo-theory.css"),
      "utf8",
    );
    expect(demoCss).toMatch(/\.demo-subtab-btn\.active\s*\{[^}]*box-shadow:\s*none;/);
    expect(demoCss).toMatch(/\.theory-module-tab\.active\s*\{[^}]*box-shadow:\s*none;/);
  });

  it("V-15: premium top brand lockup follows the selected accent in dark and light modes", () => {
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    const hudCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-hud.css"),
      "utf8",
    );

    expect(hudSrc).toContain('class="brand-mark"');
    expect(hudSrc).toContain('class="brand-lockup"');
    expect(hudSrc).toContain('class="brand-sub">PRO</span>');
    expect(hudSrc).toContain('class="brand-credit-note">by EWC</span>');
    expect(hudCss).toMatch(/\.brand-mark\s*\{[^}]*color:\s*var\(--brand-accent/);
    expect(hudCss).toMatch(/\.brand-sub\s*\{[^}]*border:\s*1px solid var\(--brand-accent/);
    expect(hudCss).toMatch(/\.brand-sub\s*\{[^}]*background:\s*var\(--accent-amber-glow\)/);
    expect(themeCss).toContain("--brand-accent: #9a3412;");
    expect(themeCss).toContain("--brand-accent: #0284c7;");
    expect(themeCss).toContain("--brand-accent: #059669;");
    expect(themeCss).toContain("--brand-accent: #7c3aed;");
    expect(themeCss).toContain("--brand-accent: #e11d48;");
    expect(lightAppCss).toMatch(/\[data-theme="light"\]\s+\.logo-accent,\s*\[data-theme="light"\]\s+\.brand-credit-note\s*\{[^}]*color:\s*var\(--brand-accent/);
  });

  it("V-13: enforces Android swipe-only pad bars, even PHONE KEYS height, compact MAIN subtab/+IMPORT bar, and fixed-width dynamic HUD/layer controls", () => {
    const controlsCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/studio-controls.css"),
      "utf8",
    );
    const themeCssSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "css/theme.css"),
      "utf8",
    );
    const grooveCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-grooves.css"),
      "utf8",
    );
    const kbCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/keyboard.css"),
      "utf8",
    );
    const hudCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-hud.css"),
      "utf8",
    );
    const stageCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/triton-stage-console.css"),
      "utf8",
    );

    // 1. Windows-only More/Less toggles + swipeable Android bars
    expect(controlsCss).toMatch(
      /html\.sg-android-native\s+\.genre-toggle-btn,\s*html\.sg-android-native\s+\.sfx-tab-toggle-btn\s*\{[^}]*display:\s*none\s*!important;/,
    );
    expect(themeCssSrc).toMatch(/\.bank-selector-scroll\s+\.bank-selector\s*\{[^}]*touch-action:\s*pan-x;/);
    expect(grooveCss).toMatch(/\.sfx-cat-tabs\s*\{[^}]*touch-action:\s*pan-x;/);

    // 2. PHONE KEYS button is even at 24px (Tier XS)
    expect(kbCss).toMatch(/\.stage-mode-btn\s*\{[^}]*height:\s*24px;/);
    expect(controlsCss).toMatch(/\.key-width-trigger-btn,\s*\.stage-mode-btn,\s*\.xy-btn\s*\{[^}]*height:\s*var\(--btn-h-xs\);/);

    // 3. Compact MAIN subtab bar & SF2 +IMPORT button (24px)
    expect(controlsCss).toMatch(/\.triton-subtab\s*\{[^}]*height:\s*24px;/);
    expect(controlsCss).toMatch(/\.triton-mode-btn\s*\{[^}]*height:\s*18px;/);
    expect(controlsCss).toMatch(/\.triton-import-btn\s*\{[^}]*height:\s*24px;/);

    // 4. Fixed widths on dynamic touch velocity & layer/pad comboboxes
    expect(controlsCss).toMatch(/#hud-accent-badge\s*\{[^}]*width:\s*34px;[^}]*flex:\s*0\s+0\s+34px;/);
    expect(controlsCss).toMatch(/#hud-velocity-readout\s*\{[^}]*width:\s*56px;[^}]*flex:\s*0\s+0\s+56px;/);
    expect(kbCss).toMatch(/\.velocity-dropdown-select,\s*\.curve-dropdown-select\s*\{[^}]*width:\s*86px;[^}]*flex:\s*0\s+0\s+86px;/);
    expect(hudCss).toMatch(/\.hud-layer-select\s*\{[^}]*width:\s*124px;[^}]*min-width:\s*124px;[^}]*max-width:\s*124px;/);
    expect(stageCss).toMatch(/\.stage-pad-profile-select\s*\{[^}]*width:\s*148px;[^}]*min-width:\s*148px;[^}]*max-width:\s*148px;/);
  });

  it("V-14: makes Setlist sidebar collapsible in PERFORM/EDIT, layers swipeable when open, and fixes PERFORM row PAD sizing & split console", () => {
    const mlSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/multi-layer-ui.js"),
      "utf8",
    );
    const editCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/triton-edit-rack.css"),
      "utf8",
    );
    const performCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/triton-timbre-perform.css"),
      "utf8",
    );
    const controlsCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/studio-controls.css"),
      "utf8",
    );

    expect(mlSrc).toContain('id="combi-sidebar-toggle"');
    expect(mlSrc).toContain("soundgig_combi_sidebar_collapsed");
    expect(mlSrc).toMatch(/this\.viewMode !== "stage"\s*\?\s*`\s*<!-- Split Keyboard Zones Console \(PERFORM & EDIT\) -->/);

    expect(editCss).toMatch(/\.combi-main-workspace\s*\{[^}]*min-width:\s*0;/);
    expect(editCss).toMatch(/\.combi-split-body:not\(\.sidebar-collapsed\)\s+\.layer-strips-rack\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)[^}]*overflow-x:\s*hidden;/);
    expect(editCss).toMatch(/\.combi-split-body\.sidebar-collapsed\s+\.layer-strips-rack\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(editCss).toMatch(/\.perform-pad-bay\s*\{[^}]*width:\s*156px;/);

    expect(performCss).toMatch(/\.perform-layer-row\s*\{[^}]*height:\s*36px;/);
    expect(controlsCss).toMatch(/\.perform-pad-btn\s*\{[^}]*height:\s*22px;/);
  });

  it("V-16: compact HUD rig chip and master volume, with readable + ACTIONS label in Sunlight Light", () => {
    const responsiveCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-responsive-chords.css"),
      "utf8",
    );
    const popoversCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-popovers.css"),
      "utf8",
    );
    const akordCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/akord-theme.css"),
      "utf8",
    );
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );

    expect(hudSrc).toContain('<span id="hud-patch-loading-badge" aria-hidden="true"></span>');

    // Compact live rig chip: full "RIG A-1" code fits without clipping or loud amber/purple clash.
    expect(responsiveCss).toMatch(/\.hud-active-rig-chip\s*\{[^}]*width:\s*80px\s*!important;/);
    expect(responsiveCss).toMatch(/\.hud-active-rig-code\s*\{[^}]*text-overflow:\s*ellipsis;/);
    expect(workstationCss).toMatch(/#hud-patch-loading-badge:empty\s*\{[^}]*display:\s*none\s*!important;/);
    expect(workstationCss).toMatch(/\.hud-active-rig-chip\.is-loading\s+#hud-patch-loading-badge:not\(:empty\)/);
    expect(akordCss).toMatch(/html:not\(\[data-theme="light"\]\) \.hud-active-rig-chip\s*\{[^}]*border:\s*1px solid #3a3d52\s*!important;/);
    expect(akordCss).toMatch(/html:not\(\[data-theme="light"\]\) \.hud-active-rig-code\s*\{[^}]*color:\s*var\(--akord-accent/);
    expect(akordCss).toMatch(/html\[data-theme="light"\] \.hud-active-rig-code\s*\{[^}]*color:\s*var\(--akord-accent-ink/);

    // Compact master volume with fixed-width readout (no HUD shifting).
    expect(responsiveCss).toMatch(/\.hud-volume-unit\s*\{[^}]*width:\s*118px\s*!important;/);
    expect(responsiveCss).toMatch(/\.hud-vol-slider\s*\{[^}]*width:\s*52px\s*!important;/);
    expect(workstationCss).toMatch(/\.hud-vol-readout\s*\{[^}]*flex:\s*0 0 30px;[^}]*text-overflow:\s*ellipsis;/);
    expect(popoversCss).toMatch(/\.hud-vol-slider::-webkit-slider-thumb\s*\{[^}]*box-shadow:\s*none;/);

    // Sunlight Light + ACTIONS toggle: dark ink on a flat light surface, icon included.
    expect(akordCss).toMatch(/html\[data-theme="light"\] \.rig-actions-toggle\s*\{[^}]*color:\s*#0369a1\s*!important;/);
    expect(akordCss).toMatch(/html\[data-theme="light"\] \.rig-actions-toggle \.sg-svg-ico\s*\{[^}]*stroke:\s*#0369a1\s*!important;/);
    expect(workstationCss).toMatch(/\.rig-actions-toggle-label\s*\{[^}]*visibility:\s*visible\s*!important;/);
  });
});
