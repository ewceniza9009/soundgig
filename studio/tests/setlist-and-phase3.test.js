import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MAX_SETLIST_SONGS,
  SETLIST_STORAGE_KEY,
  SetlistStore,
} from "../src/storage/setlist-store.js";
import { RIG_BACKUP_EXTRA_KEYS } from "../src/storage/rig-backup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_SRC = path.resolve(__dirname, "../src");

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
  });
});
