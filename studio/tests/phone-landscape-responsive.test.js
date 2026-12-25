import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSS_DIR = path.resolve(__dirname, "../src/css");

function readCss(name) {
  const fullPath = path.join(CSS_DIR, name);
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

function extractPhoneLandscapeBlock(css) {
  const marker = "@media (max-height: 460px) and (orientation: landscape)";
  const idx = css.indexOf(marker);
  if (idx === -1) return "";
  return css.slice(idx);
}

describe("Phone-landscape (6.67\" / 20:9) responsive layout invariants", () => {
  const targetFiles = [
    "workstation-responsive-chords.css",
    "workstation-views.css",
    "keyboard.css",
    "triton.css",
    "fx-rack.css",
    "workstation-grooves.css",
    "workstation-demo-theory.css",
    "media-player.css",
  ];

  it("defines a dedicated @media (max-height: 460px) and (orientation: landscape) block in all tab stylesheets", () => {
    for (const file of targetFiles) {
      const block = extractPhoneLandscapeBlock(readCss(file));
      expect(block.length, `${file} missing phone-landscape media block`).toBeGreaterThan(0);
    }
  });

  it("keeps HUD compact, tappable, and unobstructed on short landscape phones", () => {
    const block = extractPhoneLandscapeBlock(readCss("workstation-responsive-chords.css"));
    expect(block).toContain(".gig-hud-bar");
    expect(block).toContain("height: 34px !important;");
    expect(block).toContain(".ws-tab-btn");
    expect(block).toContain("height: 28px !important;");
    expect(block).toContain(".floating-license-pill");
    expect(block).toContain("display: none !important;");
    expect(block).toContain(".hud-tools-license-pill");
    expect(block).toContain("display: inline-flex !important;");

    const hudCss = readCss("workstation-hud.css");
    expect(hudCss).toMatch(
      /html\.sg-android-native\s+\.floating-license-pill\s*\{[\s\S]*?display:\s*none\s*!important;/,
    );
    expect(hudCss).toMatch(
      /html\.sg-android-native\s+\.hud-tools-license-pill\s*\{[\s\S]*?display:\s*inline-flex\s*!important;/,
    );

    const hudJs = fs.readFileSync(
      path.resolve(__dirname, "../src/components/gig-hud.js"),
      "utf8",
    );
    const midiPillIdx = hudJs.indexOf('id="hud-audio-midi-pill"');
    const licensePillIdx = hudJs.indexOf('id="hud-tools-license-btn"');
    expect(midiPillIdx).toBeGreaterThan(-1);
    expect(licensePillIdx).toBeGreaterThan(midiPillIdx);
    expect(hudJs).toContain("this.onOpenLicenseModal?.()");

    const lightCss = readCss("light-app.css");
    expect(lightCss).toContain('[data-theme="light"] .hud-tools-license-pill');

    expect(hudCss).toContain("html.sg-android-native .gig-hud-bar");
    expect(hudCss).toContain("html.sg-android-native .layer-bay");
    expect(hudCss).toContain(
      "html.sg-android-native .hud-setlist-stage-group .hud-setlist-pill-btn",
    );
    expect(hudCss).toContain("html.sg-android-native .hud-tools-license-pill");
    expect(hudCss).toMatch(
      /html\.sg-android-native\s+\.hud-unified-cockpit-pill\s+#hud-latency-val\s*\{[\s\S]*?width:\s*36px;/,
    );
  });

  it("resolves keyboard height conflict and keeps MAIN patch grid readable with keys open", () => {
    const viewsBlock = extractPhoneLandscapeBlock(readCss("workstation-views.css"));
    expect(viewsBlock).toContain(".piano-bed");
    expect(viewsBlock).toContain("height: auto !important;");
    expect(viewsBlock).toContain("min-height: 108px !important;");

    const keyboardBlock = extractPhoneLandscapeBlock(readCss("keyboard.css"));
    expect(keyboardBlock).toContain("height: 108px !important;");
    expect(keyboardBlock).toContain("height: 112px !important;");
    expect(keyboardBlock).toContain("body.mobile-stage-keys .piano-bed");
    expect(keyboardBlock).toContain("height: calc(100dvh - 88px) !important;");

    const hudCss = readCss("workstation-hud.css");
    expect(hudCss).toContain(
      "@media (max-width: 600px) and (orientation: portrait), (max-height: 460px) and (orientation: landscape)",
    );

    const tritonBlock = extractPhoneLandscapeBlock(readCss("triton.css"));
    expect(tritonBlock).toContain(".triton-realtime-bay");
    expect(tritonBlock).toContain("grid-template-columns: repeat(3, minmax(0, 1fr)) !important;");
    expect(tritonBlock).toContain("height: 36px !important;");
  });

  it("preserves 2-column landscape layout for SPLIT, CHORDS | LOOPER switcher, and scrollable STAGE/PLAYER panels", () => {
    const tritonBlock = extractPhoneLandscapeBlock(readCss("triton.css"));
    expect(tritonBlock).toContain(".split-cards-row");
    expect(tritonBlock).toContain("grid-template-columns: 1fr 1fr !important;");
    expect(tritonBlock).toContain(".snapshot-btn");
    expect(tritonBlock).toContain("width: 28px !important;");

    const viewsBlock = extractPhoneLandscapeBlock(readCss("workstation-views.css"));
    expect(viewsBlock).toContain("#app-root.view-combi #multi-layer-mount");
    expect(viewsBlock).toContain("overflow-y: auto !important;");
    expect(viewsBlock).toContain("#app-root.view-chords #middle-grid-section");
    expect(viewsBlock).toContain("flex-direction: column !important;");

    const chordsBlock = extractPhoneLandscapeBlock(readCss("workstation-responsive-chords.css"));
    expect(chordsBlock).toContain(".chords-mobile-pane-toggle");
    expect(chordsBlock).toContain('.workstation-middle-grid[data-mobile-pane="chords"] #looper-mount');
    expect(chordsBlock).toContain('.workstation-middle-grid[data-mobile-pane="looper"] #chord-pads-mount');

    const indexHtml = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");
    expect(indexHtml).toContain('id="middle-grid-section" data-mobile-pane="chords"');
    expect(indexHtml).toContain('data-chords-pane="chords"');
    expect(indexHtml).toContain('data-chords-pane="looper"');

    const playerCss = readCss("media-player.css");
    expect(playerCss).toContain("container-type: inline-size;");
    expect(playerCss).toContain("container-name: media-panel;");
    expect(playerCss).toContain("@container media-panel (max-width: 740px)");
    expect(playerCss).toContain('input[type="range"].media-volume');
    expect(playerCss).not.toMatch(/^\s*\.media-volume\s*\{/m);

    const playerBlock = extractPhoneLandscapeBlock(playerCss);
    expect(playerBlock).toContain(".media-player-panel");
    expect(playerBlock).toContain("overflow-y: auto;");
    expect(playerBlock).toContain("min-height: 48px;");
    expect(playerBlock).toContain("#app-root:not(.piano-collapsed) .media-transport");
    expect(playerBlock).toContain("flex-wrap: wrap;");
    expect(playerBlock).toContain(".media-vol-wrap");
    expect(playerBlock).toContain("min-width: 0;");

    const keyboardJs = fs.readFileSync(
      path.resolve(__dirname, "../src/components/virtual-keyboard.js"),
      "utf8",
    );
    expect(keyboardJs).toContain('id="tr-display-btn"');
    expect(keyboardJs).toContain("setTranspose(semitones)");
    expect(keyboardJs).toContain("_transposedNoteMap");
  });

  it("keeps FX, GROOVES, and DEMO headers single-row and horizontally scrollable", () => {
    const fxBlock = extractPhoneLandscapeBlock(readCss("fx-rack.css"));
    expect(fxBlock).toContain(".fx-memory-bar");
    expect(fxBlock).toContain("flex-wrap: nowrap;");
    expect(fxBlock).toContain("flex-direction: row !important;");

    const groovesBlock = extractPhoneLandscapeBlock(readCss("workstation-grooves.css"));
    expect(groovesBlock).toContain(".groove-mobile-pane-toggle");
    expect(groovesBlock).toContain(".groove-station-header");
    expect(groovesBlock).toContain("flex-wrap: nowrap;");
    expect(groovesBlock).toContain("height: 9px;");
    expect(groovesBlock).toContain('.groove-station-console[data-mobile-pane="pads"] .groove-tracks-panel');
    expect(groovesBlock).toContain("grid-template-columns: repeat(8, minmax(0, 1fr)) !important;");
    expect(groovesBlock).toContain('.groove-station-console[data-mobile-pane="loops"] .sfx-soundboard-panel');

    const grooveUiJs = fs.readFileSync(
      path.resolve(__dirname, "../src/components/groove-player-ui.js"),
      "utf8",
    );
    expect(grooveUiJs).toContain('data-groove-pane="loops"');
    expect(grooveUiJs).toContain('data-groove-pane="pads"');
    expect(grooveUiJs).toContain('data-mobile-pane="${this.mobilePane}"');

    const demoBlock = extractPhoneLandscapeBlock(readCss("workstation-demo-theory.css"));
    expect(demoBlock).toContain(".theory-nav-ribbon");
    expect(demoBlock).toContain("flex-wrap: nowrap !important;");
  });
});
