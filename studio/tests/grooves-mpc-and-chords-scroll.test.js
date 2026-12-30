import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { GroovePlayerUI, SFX_CATEGORIES } from "../src/components/groove-player-ui.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");

describe("Grooves MPC Hardware Pads, Collapsible Samples & Chords Scroll Containment", () => {
  it("removes Genuine Sax and Human Vox tabs and defaults to Drum Kits", () => {
    expect(SFX_CATEGORIES.map((c) => c.id)).toEqual([
      "drums",
      "percussion",
      "crowd",
      "nature",
      "dj",
      "weird",
    ]);
  });

  it("renders Chord-Pad-style MPC pads without TRIGGER sub-buttons across all active SFX tabs", () => {
    const ui = Object.create(GroovePlayerUI.prototype);
    ui.activeDrumKit = "rx7_drums";
    ui.activePercFamily = "latin";

    for (const cat of ["drums", "percussion", "crowd", "nature", "dj", "weird"]) {
      ui.activeSfxCategory = cat;
      const html = ui.renderSfxPads();
      expect(html).toContain("groove-mpc-pad");
      expect(html).toContain("groove-pad-num");
      expect(html).toContain("groove-pad-light");
      expect(html).not.toContain("sfx-trigger-btn");
    }

    ui.activeSfxCategory = "crowd";
    const crowdHtml = ui.renderSfxPads();
    for (const padId of [
      "applause_clapping",
      "applause_warm",
      "applause_stage",
      "applause_cheers",
      "applause_ovation",
      "applause_roar",
    ]) {
      expect(crowdHtml).toContain(`data-sfx-id="${padId}"`);
    }
  });

  it("includes collapsible Samples / Backing Groove Loops controls and full-width CSS rules", () => {
    const grooveJs = fs.readFileSync(
      path.join(STUDIO_SRC, "components/groove-player-ui.js"),
      "utf8",
    );
    expect(grooveJs).toContain("btn-groove-loops-collapse");
    expect(grooveJs).toContain("btn-groove-loops-expand");
    expect(grooveJs).toContain("soundgig_grooves_loops_collapsed");

    const grooveCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-grooves.css"),
      "utf8",
    );
    expect(grooveCss).toContain(".groove-station-body.loops-collapsed");
    expect(grooveCss).toContain(".sfx-pad-card.groove-mpc-pad");
  });

  it("clamps Chords tab height above the virtual keyboard so Basic Chords pads scroll cleanly", () => {
    const chordsCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/workstation-responsive-chords.css"),
      "utf8",
    );
    expect(chordsCss).toMatch(/\.workstation-middle-grid\s*\{[\s\S]*min-height:\s*0;[\s\S]*height:\s*100%;/);
    expect(chordsCss).toMatch(/#chord-pads-mount[\s\S]*min-height:\s*0;[\s\S]*height:\s*100%;/);
    expect(chordsCss).toMatch(/\.chord-pads-grid\s*\{[\s\S]*overflow-y:\s*auto;[\s\S]*overscroll-behavior:\s*contain;/);
  });

  it("highlights Major chord pads in both dark and light modes with higher specificity than base rules", () => {
    const akordCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/akord-theme.css"),
      "utf8",
    );
    const darkBaseIdx = akordCss.indexOf('html:not([data-theme="light"]) .chord-pad {');
    const lightBaseIdx = akordCss.indexOf('[data-theme="light"] .chord-pad {');
    const activeIdx = akordCss.indexOf('html:not([data-theme="light"]) .chord-pad.active,');
    expect(darkBaseIdx).toBeGreaterThan(-1);
    expect(lightBaseIdx).toBeGreaterThan(darkBaseIdx);
    expect(activeIdx).toBeGreaterThan(lightBaseIdx);
    expect(akordCss).toContain('[data-theme="light"] .chord-pad.active,');
    expect(akordCss).toContain(".chord-pad.chord-q-major.active");
    expect(akordCss).toContain('[data-theme="light"] .chord-pad.active .pad-name');
    expect(akordCss).toContain('[data-theme="light"] .chord-pad.active .pad-voicing');
  });

  it("lists only valid Gemini models defaulting to gemini-3.8-flash", async () => {
    const { GEMINI_MODELS, getGeminiModel } = await import("../src/utils/ai-chord-chart.js");
    const ids = GEMINI_MODELS.map((m) => m.id);
    expect(ids).toEqual([
      "gemini-3.8-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-pro-preview",
      "gemini-2.5-flash",
    ]);
    expect(ids).not.toContain("gemini-3.7-flash");
    expect(ids).not.toContain("gemini-2.5-pro");
    expect(getGeminiModel()).toBe("gemini-3.8-flash");
  });

  it("auto-compacts Stage EDIT 4-column grid when Setlist sidebar is expanded and avoids bare monospace", () => {
    const editCss = fs.readFileSync(path.join(STUDIO_SRC, "css/triton-edit-rack.css"), "utf8");
    expect(editCss).toMatch(/\.combi-split-body:not\(\.sidebar-collapsed\)\s+\.layer-strips-rack\s*\{[\s\S]*?repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    expect(editCss).not.toContain("minmax(225px, 1fr)");

    for (const rel of [
      "css/workstation-demo-theory.css",
      "css/workstation-grooves.css",
      "css/workstation-responsive-chords.css",
    ]) {
      const css = fs.readFileSync(path.join(STUDIO_SRC, rel), "utf8");
      expect(css, `${rel} must not use bare font-family: monospace`).not.toMatch(/font-family:\s*monospace\s*;/);
    }
  });
});
