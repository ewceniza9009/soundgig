import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MAX_SETLIST_SONGS,
  SETLIST_STORAGE_KEY,
  SetlistStore,
  formatSetlistNotesHtml,
} from "../src/storage/setlist-store.js";
import { RIG_BACKUP_EXTRA_KEYS } from "../src/storage/rig-backup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");

function readCssBundle(fullPath) {
  const raw = fs.readFileSync(fullPath, "utf8");
  const dir = path.dirname(fullPath);
  return raw.replace(/@import\s+["']([^"']+)["'];/g, (_, target) => {
    const resolved = path.resolve(dir, target);
    return fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "";
  });
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
  };
}

describe("Phase 2 & 3: Setlist Store, Favorites, FX A/B, and SVG Icon Hygiene", () => {
  it("persists, reorders, steps, and updates songs & notes in SetlistStore", () => {
    const storage = createMemoryStorage();
    const store = new SetlistStore(storage);

    const s1 = store.addSong({
      title: "Opening Worship",
      bank: "A",
      slot: 1,
      bpm: 74,
      transpose: -1,
      notes: "Gmaj7 - Em7 - Bm7 - D",
    });
    const s2 = store.addSong({
      title: "Chorus Lift",
      bank: "b",
      slot: 99, // clamps to 8
      bpm: 120,
      transpose: 12, // clamps to +6
      notes: "Bring strings up on bridge",
    });

    expect(s1?.title).toBe("Opening Worship");
    expect(s2?.bank).toBe("B");
    expect(s2?.slot).toBe(8);
    expect(s2?.transpose).toBe(6);
    expect(store.songs.length).toBe(2);

    // Move song 2 up to index 0
    expect(store.moveSong(s2.id, -1)).toBe(true);
    expect(store.songs[0].id).toBe(s2.id);

    // Update notes & verify persistence across reload
    store.updateSong(s1.id, { notes: "Updated chord chart" });
    const reloaded = new SetlistStore(storage);
    expect(reloaded.songs.length).toBe(2);
    expect(reloaded.songs[1].notes).toBe("Updated chord chart");

    // Step forward/backward wraps cleanly
    expect(reloaded.step(1)?.id).toBe(s1.id);
    expect(reloaded.step(1)?.id).toBe(s2.id);

    // Rig Backup v2 includes Setlist v2 and Favorites
    expect(RIG_BACKUP_EXTRA_KEYS.setlistV2).toBe(SETLIST_STORAGE_KEY);
    expect(RIG_BACKUP_EXTRA_KEYS.favoritePrograms).toBe(
      "soundgig_favorite_programs_v1",
    );
    expect(MAX_SETLIST_SONGS).toBe(64);
  });

  it("wires Setlist drawer in TOOLS, FAV mode on MAIN, FX A/B compare, and sgIcon in GROOVES", () => {
    const gigHud = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    expect(gigHud).toContain("hud-setlist-drawer-btn");
    expect(gigHud).toContain("new SetlistDrawer(");

    const tritonUi = fs.readFileSync(
      path.join(STUDIO_SRC, "components/triton-workstation-ui.js"),
      "utf8",
    );
    expect(tritonUi).toContain('data-browse-mode="FAV"');
    expect(tritonUi).toContain("toggleFavorite(");
    expect(tritonUi).toContain("soundgig_favorite_programs_v1");
    expect(tritonUi).toMatch(
      /if \(this\.browseMode === "FAV"\) \{\s*return "";\s*\}/,
    );

    const fxUi = fs.readFileSync(
      path.join(STUDIO_SRC, "components/fx-rack-ui.js"),
      "utf8",
    );
    expect(fxUi).toContain('id="fx-ab-btn"');
    expect(fxUi).toContain("_abLiveSnapshot");

    const groovesUi = fs.readFileSync(
      path.join(STUDIO_SRC, "components/groove-player-ui.js"),
      "utf8",
    );
    expect(groovesUi).not.toContain("🎵 SYNCHRONIZED");
    expect(groovesUi).not.toContain(">🔊<");
    expect(groovesUi).toContain('sgIcon("volume", 13)');
    expect(groovesUi).toContain('sgIcon("music", 12)');

    // Dedicated SETLIST pill replaces unused GIG button; theme toggle lives in License modal
    expect(gigHud).toContain("hud-setlist-pill-btn");
    expect(gigHud).not.toContain('id="hud-gig-btn"');
    expect(gigHud).not.toContain('id="hud-sunlight-btn"');
    const licenseModal = fs.readFileSync(
      path.join(STUDIO_SRC, "components/license-modal.js"),
      "utf8",
    );
    expect(licenseModal).toContain('id="license-theme-toggle-btn"');
  });

  it("supports musical key, drag reorderSong, duplicateSong, and XSS-safe chord chart formatting", () => {
    const storage = createMemoryStorage();
    const store = new SetlistStore(storage);

    const s1 = store.addSong({ title: "Song A", key: "G", bank: "A", slot: 1, bpm: 76 });
    const s2 = store.addSong({ title: "Song B", key: "Eb", bank: "B", slot: 2, bpm: 120 });
    const s3 = store.addSong({ title: "Song C", key: "F#m", bank: "C", slot: 3, bpm: 92 });

    expect(s1?.key).toBe("G");
    expect(store.activeIndex).toBe(2); // s3 active
    expect(store.reorderSong(s3.id, s1.id)).toBe(true);
    expect(store.songs.map((s) => s.id)).toEqual([s3.id, s1.id, s2.id]);
    expect(store.getActiveSong()?.id).toBe(s3.id);

    const dup = store.duplicateSong(s1.id);
    expect(dup?.title).toBe("Song A (Copy)");
    expect(dup?.key).toBe("G");
    expect(store.songs.length).toBe(4);

    const html = formatSetlistNotesHtml("[Chorus]\nGmaj7 - Em7\nCue: Swell pad <script>alert(1)</script>");
    expect(html).toContain('class="setlist-note-section" data-line-index="0">Chorus</div>');
    expect(html).toContain('class="setlist-note-cue"');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("persists direct patchId/patchName on Setlist songs, fixes 2-arg recallSlot, and covers Stage light-mode controls", () => {
    const storage = createMemoryStorage();
    const store = new SetlistStore(storage);

    const legacy = store.addSong({ title: "Legacy Song", bank: "B", slot: 4 });
    expect(legacy?.patchId).toBe("");
    expect(legacy?.patchName).toBe("");

    const patched = store.addSong({
      title: "Patched Song",
      bank: "A",
      slot: 1,
      patchId: "combi:neo_soul_chill",
      patchName: "Neo-Soul Chill",
    });
    expect(patched?.patchId).toBe("combi:neo_soul_chill");
    expect(patched?.patchName).toBe("Neo-Soul Chill");

    const reloaded = new SetlistStore(storage);
    expect(reloaded.songs[1].patchId).toBe("combi:neo_soul_chill");
    expect(reloaded.songs[1].patchName).toBe("Neo-Soul Chill");

    const drawerSrc = fs.readFileSync(
      path.join(STUDIO_SRC, "components/setlist-drawer.js"),
      "utf8",
    );
    expect(drawerSrc).toContain("registrationManager.recallSlot?.(song.bank, song.slot)");
    expect(drawerSrc).not.toContain("registrationManager.recallSlot?.(song.slot)");
    expect(drawerSrc).toContain('id="setlist-edit-patch"');
    expect(drawerSrc).toContain('id="btn-setlist-use-live-patch"');
    expect(drawerSrc).toContain("applyPatch(song.patchId)");

    const lightCss = fs.readFileSync(
      path.join(STUDIO_SRC, "css/light-app.css"),
      "utf8",
    );
    expect(lightCss).toContain('[data-theme="light"] .layer-solo-btn');
    expect(lightCss).toContain('[data-theme="light"] .layer-solo-btn.active');
    expect(lightCss).toContain('[data-theme="light"] .layer-power-btn.active');
    expect(lightCss).toContain('[data-theme="light"] .stage-ms-btn.solo.active');
    expect(lightCss).toContain('[data-theme="light"] .perform-pad-select');
    expect(lightCss).toContain('[data-theme="light"] .layer-fx-select');
    expect(lightCss).toContain('[data-theme="light"] .strip-pad-quick-select');
    expect(lightCss).toContain('[data-theme="light"] .setlist-meta-pill.is-patch');

    // Macro & Tonic Pad slider polish + Setlist patch routing parity
    const multiUi = fs.readFileSync(
      path.join(STUDIO_SRC, "components/multi-layer-ui.js"),
      "utf8",
    );
    expect(multiUi).toContain("macro-cell macro-cell-drone");
    expect(multiUi).not.toContain('style="display:flex;align-items:center;justify-content:space-between;width:100%;"');

    const tritonCss = readCssBundle(
      path.join(STUDIO_SRC, "css/triton.css"),
    );
    expect(tritonCss).toMatch(/\.macro-cell\.macro-cell-drone\s*\{[^}]*min-width:\s*155px;/);
    expect(tritonCss).toMatch(
      /input\[type="range"\]\.macro-slider\s*\{[^}]*width:\s*0;[^}]*background:\s*transparent;/,
    );

    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+input\[type="range"\]\.macro-slider,[\s\S]*?background:\s*transparent\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+\.drone-vol-control\s+input\[type="range"\]\s*\{\s*background:\s*transparent\s*!important;/,
    );

    const browserCss = fs.readFileSync(
      path.join(STUDIO_SRC, "components/custom-patch-browser.css"),
      "utf8",
    );
    expect(browserCss).toMatch(/\.drone-vol-control\s+\.vol-icon\s*\{[^}]*flex-shrink:\s*0;/);
    expect(browserCss).toMatch(
      /\.drone-vol-control\s+input\[type="range"\]\s*\{[^}]*width:\s*0;[^}]*min-width:\s*0;/,
    );

    const gigHud = fs.readFileSync(
      path.join(STUDIO_SRC, "components/gig-hud.js"),
      "utf8",
    );
    const catalog = fs.readFileSync(
      path.join(STUDIO_SRC, "components/hud/hud-preset-catalog.js"),
      "utf8",
    );
    expect(gigHud).toContain('selectedId.startsWith("dual:")');
    expect(gigHud).toContain('selectedId.startsWith("custom:")');
    expect(gigHud).toContain("opts.fromSetlist && multiLayerEngine.isDualLayerActive");
    expect(catalog).toContain('id: "combi:acid_jazz_afterhours"');
    expect(catalog).toContain('id: "combi:bebop_quartet"');
    expect(catalog).not.toContain('id: "combi:acid_jazz_groove"');
    expect(catalog).not.toContain('id: "combi:blue_note_trio"');
    expect(drawerSrc).toContain("applySelectedSound?.(id, { fromSetlist: true })");

    // Authoritative unified Light Mode range sliders across the entire Studio
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+input\[type="range"\]:not\(\.sr-only\):not\(\.media-seek\)\s*\{[^}]*background:\s*transparent\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+input\[type="range"\]:not\(\.sr-only\):not\(\.media-seek\)::-webkit-slider-runnable-track\s*\{[^}]*background:\s*#cbd5e1\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+input\[type="range"\]:not\(\.sr-only\):not\(\.media-seek\)::-moz-range-track\s*\{[^}]*background:\s*#cbd5e1\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+input\[type="range"\]:not\(\.sr-only\):not\(\.media-seek\)::-webkit-slider-thumb\s*\{[^}]*border:\s*1\.5px\s+solid\s+#0284c7\s*!important;/,
    );
    expect(lightCss).toMatch(
      /\[data-theme="light"\]\s+input\[type="range"\]:not\(\.sr-only\):not\(\.media-seek\)::-moz-range-thumb\s*\{[^}]*border:\s*1\.5px\s+solid\s+#0284c7\s*!important;/,
    );
    expect(lightCss).toContain('[data-theme="light"] input[type="range"].media-seek');
  });
});
