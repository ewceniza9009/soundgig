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
      /\.floating-license-pill\s*\{[\s\S]*?top:\s*auto;[\s\S]*?bottom:\s*6px;/,
    );
    expect(appJs).toContain("if (saved.top < 96)");
  });

  it("V-5 / V-6: keeps the floating license pill and hides redundant Android controls", () => {
    const hudSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    expect(hudSrc).toContain('id="hud-mem-logger"');
    expect(hudSrc).toMatch(
      /class="hud-system-status"[\s\S]*id="hud-latency-pill"[\s\S]*id="hud-mem-logger"/,
    );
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
});
