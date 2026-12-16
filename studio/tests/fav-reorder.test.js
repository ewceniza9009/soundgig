import { describe, it, expect, beforeEach } from "vitest";
import { TritonWorkstationUI } from "../src/components/triton-workstation-ui.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

function createFakeUi(initialFavIds = []) {
  const ui = Object.create(TritonWorkstationUI.prototype);
  ui.browseMode = "FAV";
  ui.activeSubTab = "BROWSER";
  ui.activeBankId = "USER_A";
  ui.activeProg = null;
  ui.focusedProgramId = null;
  ui.favArrangeMode = false;
  ui._lastMovedFavId = null;
  ui.favoriteIds = new Set(initialFavIds);
  ui._getAllCanonicalProgramsWithSource = () => [
    { id: "p_a", num: "001", name: "Concert Grand", _sourceBankId: "USER_A", _sourceBankLabel: "USER A" },
    { id: "p_b", num: "002", name: "Warm Rhodes", _sourceBankId: "USER_A", _sourceBankLabel: "USER A" },
    { id: "p_c", num: "003", name: "Worship Pad", _sourceBankId: "USER_B", _sourceBankLabel: "USER B" },
    { id: "p_d", num: "004", name: "Brass Section", _sourceBankId: "USER_B", _sourceBankLabel: "USER B" },
  ];
  ui.isGridCellActive = () => false;
  return ui;
}

describe("MAIN FAV Patch Reordering", () => {
  beforeEach(() => {
    globalThis.localStorage = createMemoryStorage();
  });

  it("returns pinned favorites in the user's custom order rather than canonical bank order", () => {
    const ui = createFakeUi(["p_c", "p_a", "p_d"]);
    expect(ui.getGridPrograms().map((p) => p.id)).toEqual(["p_c", "p_a", "p_d"]);
  });

  it("moves favorites earlier/later with moveFavorite() and persists to localStorage", () => {
    const ui = createFakeUi(["p_a", "p_b", "p_c"]);

    // Boundary checks: first cannot move earlier, last cannot move later
    expect(ui.moveFavorite("p_a", -1)).toBe(false);
    expect(ui.moveFavorite("p_c", 1)).toBe(false);

    // Move p_c earlier -> [p_a, p_c, p_b]
    expect(ui.moveFavorite("p_c", -1)).toBe(true);
    expect(ui.getOrderedFavoriteIds()).toEqual(["p_a", "p_c", "p_b"]);
    expect(JSON.parse(localStorage.getItem("soundgig_favorite_programs_v1"))).toEqual([
      "p_a",
      "p_c",
      "p_b",
    ]);

    // Move p_a later -> [p_c, p_a, p_b]
    expect(ui.moveFavorite("p_a", 1)).toBe(true);
    expect(ui.getGridPrograms().map((p) => p.id)).toEqual(["p_c", "p_a", "p_b"]);
  });

  it("reorders favorites via drag-and-drop reorderFavorite(sourceId, targetId) and persists", () => {
    const ui = createFakeUi(["p_a", "p_b", "p_c", "p_d"]);

    expect(ui.reorderFavorite("p_d", "p_a")).toBe(true);
    expect(ui.getOrderedFavoriteIds()).toEqual(["p_d", "p_a", "p_b", "p_c"]);
    expect(ui.reorderFavorite("p_a", "p_a")).toBe(false);
    expect(ui.reorderFavorite("p_missing", "p_a")).toBe(false);

    // Reload into a fresh instance from localStorage
    const reloaded = createFakeUi([]);
    reloaded.favoriteIds = reloaded._loadFavorites();
    expect(reloaded.getGridPrograms().map((p) => p.id)).toEqual(["p_d", "p_a", "p_b", "p_c"]);
  });

  it("renders the ARRANGE toolbar, numbered order badges, and nudge controls in Arrange Mode", () => {
    const ui = createFakeUi(["p_b", "p_a"]);
    const normalHtml = ui.renderTouchViewContent(ui.getGridPrograms());
    expect(normalHtml).toContain("triton-fav-arrange-btn");
    expect(normalHtml).toContain("ARRANGE");
    expect(normalHtml).toContain("#1");
    expect(normalHtml).toContain("#2");
    expect(normalHtml).not.toContain("fav-nudge-group");

    ui.favArrangeMode = true;
    ui._lastMovedFavId = "p_b";
    const arrangeHtml = ui.renderTouchViewContent(ui.getGridPrograms());
    expect(arrangeHtml).toContain("DONE");
    expect(arrangeHtml).toContain("is-fav-arranging");
    expect(arrangeHtml).toContain("fav-nudge-group");
    expect(arrangeHtml).toContain("fav-drag-grip");
    expect(arrangeHtml).toContain("fav-just-moved");
  });
});
