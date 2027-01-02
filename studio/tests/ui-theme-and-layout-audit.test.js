import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const CSS_DIR = resolve(import.meta.dirname, "../src/css");

function readCss(name) {
  return readFileSync(resolve(CSS_DIR, name), "utf8");
}

function extractBlock(css, selectorRegex) {
  const match = css.match(selectorRegex);
  if (!match) return "";
  return match[1] || "";
}

function parseHexVars(block) {
  /** @type {Record<string, string>} */
  const vars = {};
  const re = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g;
  for (const m of block.matchAll(re)) {
    vars[m[1]] = m[2].toLowerCase();
  }
  return vars;
}

function relativeLuminance(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("UI Theme, WCAG Contrast & Layout Stability Audit", () => {
  const themeCss = readCss("theme.css");
  const popoversCss = readCss("workstation-popovers.css");
  const mediaPlayerCss = readCss("media-player.css");

  const darkVars = parseHexVars(extractBlock(themeCss, /:root\s*\{([\s\S]*?)\n\}/));
  const lightVars = parseHexVars(
    extractBlock(themeCss, /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/),
  );

  const requiredPairs = [
    ["--sg-pill-fg", "--sg-pill-bg"],
    ["--sg-pill-key-fg", "--sg-pill-key-bg"],
    ["--text-primary", "--bg-base"],
    ["--text-primary", "--sg-card-bg"],
    ["--text-secondary", "--sg-card-bg"],
  ];

  it("defines all semantic stage UI tokens in both Dark and Light themes", () => {
    for (const [fg, bg] of requiredPairs) {
      expect(darkVars[fg], `Dark missing ${fg}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(darkVars[bg], `Dark missing ${bg}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(lightVars[fg], `Light missing ${fg}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(lightVars[bg], `Light missing ${bg}`).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("enforces WCAG AA (>= 4.5:1) contrast on all semantic Dark Mode pairs", () => {
    for (const [fg, bg] of requiredPairs) {
      const ratio = contrastRatio(darkVars[fg], darkVars[bg]);
      expect(
        ratio,
        `Dark contrast ${fg} (${darkVars[fg]}) on ${bg} (${darkVars[bg]}) = ${ratio.toFixed(2)}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("enforces WCAG AA (>= 4.5:1) contrast on all semantic Light Mode pairs", () => {
    for (const [fg, bg] of requiredPairs) {
      const ratio = contrastRatio(lightVars[fg], lightVars[bg]);
      expect(
        ratio,
        `Light contrast ${fg} (${lightVars[fg]}) on ${bg} (${lightVars[bg]}) = ${ratio.toFixed(2)}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses semantic pill tokens for Setlist key and badge pills", () => {
    expect(popoversCss).toContain("var(--sg-pill-key-fg");
    expect(popoversCss).toContain("var(--sg-pill-key-bg");
    expect(popoversCss).toContain("var(--sg-pill-fg");
    expect(popoversCss).toContain("var(--sg-pill-bg");
  });

  it("preserves rounded clipping on media player visualizer containers", () => {
    expect(mediaPlayerCss).toMatch(/border-radius\s*:/);
    expect(mediaPlayerCss).toMatch(/overflow\s*:\s*hidden/);
  });

  it("unifies plain borderless close buttons, pill switches, crisp arrow steppers, and compact FADE button", () => {
    const akordCss = readCss("akord-theme.css");
    const controlsCss = readCss("studio-controls.css");
    const multiLayerSrc = readFileSync(
      resolve(import.meta.dirname, "../src/components/multi-layer-ui.js"),
      "utf8",
    );
    const browserSrc = readFileSync(
      resolve(import.meta.dirname, "../src/components/custom-patch-browser.js"),
      "utf8",
    );

    // Unified plain borderless icon close button selectors
    for (const sel of [
      ".dialog-close-btn",
      ".hud-vol-pop-close",
      ".hud-system-popover-close",
      ".bpm-pop-close",
      ".setlist-btn-close",
      ".sg-health-close",
      ".sg-sync-close",
      ".crash-recovery-close",
      ".latency-pop-close",
      ".timbre-modal-close",
      ".triton-sheet-close",
      ".logger-modal-close",
      ".logger-close-btn",
      ".dsp-close-btn",
      ".curve-editor-close",
      ".sg-shortcuts-close",
      ".ak-select-close",
      ".sg-cockpit-close",
      "#sg-cockpit-close",
      ".sg-ui-close",
    ]) {
      expect(akordCss).toContain(sel);
    }
    const closeBlock = extractBlock(
      akordCss,
      /\.dialog-close-btn,[\s\S]*?\.sg-ui-close\s*\{([\s\S]*?)\}/,
    );
    expect(closeBlock).toContain("border: none !important;");
    expect(closeBlock).toContain("background: transparent !important;");
    expect(closeBlock).toContain("border-radius: 6px !important;");
    expect(closeBlock).not.toContain("999px");

    // Pill toggle switch (no text-box OFF/ON button)
    expect(popoversCss).toContain(".hud-system-popover-toggle::before");
    expect(popoversCss).not.toContain("content: attr(data-off)");
    expect(popoversCss).not.toContain("content: attr(data-on)");

    // Crisp SVG arrows replacing raw Unicode triangles
    expect(multiLayerSrc).toContain('id="combi-prev-btn"');
    expect(multiLayerSrc).toContain('sgIcon("chevronLeft", 13)');
    expect(multiLayerSrc).toContain('sgIcon("chevronRight", 13)');
    expect(akordCss).toContain(".preset-arrow-btn:not(.stage-song-nav-btn)");

    // Compact FADE button removed from Tier SM 28px list
    const tierSmBlock = extractBlock(
      controlsCss,
      /Tier SM[\s\S]*?\.media-chip,([\s\S]*?)\{/,
    );
    expect(tierSmBlock).not.toContain(".drone-stop-btn");
    expect(tierSmBlock).not.toContain(".save-btn");
    expect(akordCss).toContain("#multi-layer-mount .drone-stop-btn");
    expect(browserSrc).not.toContain("■ FADE");
  });
});
