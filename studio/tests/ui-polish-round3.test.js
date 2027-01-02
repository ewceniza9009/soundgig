import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.resolve(__dirname, "..", rel), "utf8");

describe("Round 3 UI polish regressions", () => {
  it("Stage OUT meter animates transform over non-zero height and reads real native peakL/peakR", () => {
    const hud = read("src/components/gig-hud.js");
    const viewsCss = read("src/css/workstation-views.css");

    expect(hud).not.toContain('id="stage-meter-bar-l" style="height:0%"');
    expect(hud).not.toContain('id="stage-meter-bar-r" style="height:0%"');
    expect(hud).toContain("rustBridge.telemetry?.peakL");
    expect(hud).toContain("rustBridge.telemetry?.peakR");
    expect(viewsCss).toMatch(/\.stage-meter-card\s+\.stage-meter-fill\s*\{[^}]*height:\s*100%\s*!important/);
  });

  it("themes Kaoss X/Y pad and side wheels completely in Akord light mode", () => {
    const lightCss = read("src/css/light-app.css");
    expect(lightCss).toContain('[data-theme="light"] .xy-touch-surface');
    expect(lightCss).toContain('[data-theme="light"] .xy-mini-btn');
    expect(lightCss).toContain('[data-theme="light"] .side-wheel-track');
    expect(lightCss).toContain('[data-theme="light"] .side-wheel-roller');
  });

  it("uses Akord accent tokens instead of hardcoded sky-blue in User Sound Import modal", () => {
    const modalsCss = read("src/css/workstation-modals.css");
    const importJs = read("src/components/user-sound-import-modal.js");
    const primaryMatch = modalsCss.match(/\.sg-ui-btn--primary\s*\{[^}]*\}/);
    expect(primaryMatch?.[0]).toContain("var(--akord-accent");
    expect(primaryMatch?.[0]).not.toContain("#0284c7");
    expect(importJs).toContain('sgIcon("play"');
    expect(importJs).toContain("sg-ui-eyebrow");
  });

  it("uses refined Akord TOOLS buttons and avoids clipping repair status inside compact bank icon buttons", () => {
    const licJs = read("src/components/license-modal.js");
    expect(licJs).toContain('class="lic-tool-btn lic-tool-btn--primary" id="license-backup-export-btn"');
    expect(licJs).toContain('class="lic-tool-btn" id="license-backup-import-btn"');
    expect(licJs).toContain('class="lic-tool-btn" id="license-backup-restore-last-btn"');
    expect(licJs).toContain('class="lic-tool-btn" id="license-backup-sync-btn"');
    expect(licJs).not.toContain('btn.textContent = repair ? "REPAIRING..." : "STARTING..."');
    expect(licJs).not.toContain('btn.textContent = "ANDROID ONLY"');
    expect(licJs).toContain("sb-row-status");
  });
});
