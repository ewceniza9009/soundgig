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
});
