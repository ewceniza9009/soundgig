import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeHtml, escapeAttr } from "../src/utils/escape-html.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

const XSS_PAYLOADS = [
  `<img src=x onerror=alert(1)>`,
  `<script>alert("xss")</script>`,
  `" onmouseover="alert(1)" data-x="`,
  `' onfocus='alert(1)'`,
  "`${alert(1)}`",
  `</option><svg/onload=alert(1)>`,
];

describe("S-1: Tauri Bridge & CSP Hardening", () => {
  it("disables withGlobalTauri and removes blob: from script-src and connect-src in tauri.conf.json", () => {
    const confPath = path.join(REPO_ROOT, "crates", "soundgig-tauri", "tauri.conf.json");
    const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));

    expect(conf.app.withGlobalTauri).toBe(false);

    const csp = conf.app.security.csp;
    expect(csp["script-src"]).not.toContain("blob:");
    expect(csp["connect-src"]).not.toContain("blob:");
    expect(csp["style-src"]).not.toContain("'unsafe-inline'");
    expect(csp["object-src"]).toContain("'none'");
    expect(csp["base-uri"]).toContain("'none'");
    // blob: is intentionally retained ONLY for local MediaPlayerEngine audio/image decoding
    expect(csp["media-src"]).toContain("blob:");
    expect(csp["img-src"]).toContain("blob:");
  });

  it("removes blob: from script-src/connect-src and extracts inline <style> out of studio/index.html", () => {
    const html = fs.readFileSync(path.join(STUDIO_ROOT, "index.html"), "utf8");
    const cspMatch = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    expect(cspMatch).toBeTruthy();

    const directives = Object.fromEntries(
      cspMatch[1]
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const [name, ...vals] = part.split(/\s+/);
          return [name, vals];
        }),
    );

    expect(directives["script-src"]).not.toContain("blob:");
    expect(directives["connect-src"]).not.toContain("blob:");
    expect(directives["style-src"]).not.toContain("'unsafe-inline'");
    expect(directives["object-src"]).toContain("'none'");
    expect(directives["base-uri"]).toContain("'none'");
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).toContain('/src/css/startup-loader.css');
  });

  it("never references window.__TAURI__ anywhere in studio/src", () => {
    const srcDir = path.join(STUDIO_ROOT, "src");
    const violations = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js")) {
          const content = fs.readFileSync(full, "utf8");
          if (/\b__TAURI__\b/.test(content)) {
            violations.push(path.relative(STUDIO_ROOT, full));
          }
        }
      }
    };
    walk(srcDir);
    expect(violations).toEqual([]);
  });

  describe("rustBridge._invoke allow-list enforcement", () => {
    let mockInvoke;

    beforeEach(() => {
      vi.resetModules();
      mockInvoke = vi.fn(() => Promise.resolve("ok"));
      globalThis.window = {
        __TAURI_INTERNALS__: { invoke: mockInvoke },
      };
    });

    afterEach(() => {
      delete globalThis.window;
    });

    it("blocks arbitrary non-allowlisted native commands and allows documented ones", async () => {
      const { rustBridge, ALLOWED_NATIVE_COMMANDS } = await import(
        "../src/audio/rust-native-bridge.js"
      );
      expect(ALLOWED_NATIVE_COMMANDS.has("sg_note_on")).toBe(true);
      expect(ALLOWED_NATIVE_COMMANDS.has("revoke_media")).toBe(true);

      const blocked = await rustBridge._invoke("exec_shell_cmd", { cmd: "whoami" });
      expect(blocked).toBeNull();
      expect(mockInvoke).not.toHaveBeenCalled();

      const allowed = await rustBridge._invoke("sg_panic");
      expect(allowed).toBe("ok");
      expect(mockInvoke).toHaveBeenCalledWith("sg_panic", undefined);
    });
  });
});

describe("S-2: XSS Neutralization & Static innerHTML Guard", () => {
  it("neutralizes all XSS and attribute-breaking payloads via escapeHtml and escapeAttr", () => {
    for (const payload of XSS_PAYLOADS) {
      const htmlSafe = escapeHtml(payload);
      expect(htmlSafe).not.toContain("<");
      expect(htmlSafe).not.toContain(">");
      expect(htmlSafe).not.toContain('"');
      expect(htmlSafe).not.toContain("'");

      const attrSafe = escapeAttr(payload);
      expect(attrSafe).not.toContain("<");
      expect(attrSafe).not.toContain(">");
      expect(attrSafe).not.toContain('"');
      expect(attrSafe).not.toContain("'");
      expect(attrSafe).not.toContain("`");
    }
  });

  it("has zero unescaped template interpolations in all S-2 audited UI components", () => {
    // Targets audited in QUALITY_10_RESOLUTION.md S-2
    const auditedFiles = [
      "src/components/gig-hud.js",
      "src/components/triton-workstation-ui.js",
      "src/components/demo-station.js",
      "src/components/multi-layer-ui.js",
      "src/components/groove-player-ui.js",
      "src/components/chord-pads.js",
      "src/components/logger-ui.js",
    ];

    // Patterns for raw unescaped user/metadata interpolations that previously caused XSS sinks
    const bannedPatterns = [
      /<optgroup\s+label="\$\{(?!escapeAttr\(|esc\()[^}]+\}"/g,
      /<option\s+value="\$\{(?!escapeAttr\(|esc\()[^}]+\}"/g,
      /data-(?:bank|prog-id|sfx-id|drum-kit)="\$\{(?!escapeAttr\(|esc\()[^}]+\}"/g,
      /id="triton-search-input"[^>]*value="\$\{(?!escapeAttr\()[^}]+\}"/g,
      /<div class="lcd-main-title"[^>]*>\$\{(?!escapeHtml\()[^}]+\}<\/div>/g,
      /<span class="prog-name-label">\$\{(?!escapeHtml\()[^}]+\}<\/span>/g,
      /<span class="latency-pop-val">\$\{(?!escapeHtml\()[^}]+\}<\/span>/g,
      /<div class="sfx-pad-name">\$\{(?!escapeHtml\()[^}]+\}<\/div>/g,
      /<div class="pad-name">\$\{(?!escapeHtml\()[^}]+\}<\/div>/g,
      /el\.innerHTML\s*=\s*`[^`]*\$\{chordBadge\}/g,
    ];

    const violations = [];
    for (const rel of auditedFiles) {
      const content = fs.readFileSync(path.join(STUDIO_ROOT, rel), "utf8");
      for (const rx of bannedPatterns) {
        rx.lastIndex = 0;
        const m = content.match(rx);
        if (m) {
          violations.push(`${rel}: matched ${m[0]}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
