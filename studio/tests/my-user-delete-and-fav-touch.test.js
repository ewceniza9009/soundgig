import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TritonWorkstationUI } from "../src/components/triton-workstation-ui.js";
import { CustomModal } from "../src/components/custom-modal.js";
import { rustBridge } from "../src/audio/rust-native-bridge.js";
import { patchStorage } from "../src/storage/patch-storage-manager.js";
import { splitPresetStore } from "../src/storage/split-preset-store.js";

const readSrc = (rel) => readFileSync(resolve(process.cwd(), "src", rel), "utf8");

function makeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      const arr = [...(listeners.get(type) || [])];
      for (const fn of arr) fn(ev);
    },
  };
}

function makeFakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === true) set.add(c);
      else if (force === false) set.delete(c);
      else if (set.has(c)) set.delete(c);
      else set.add(c);
      return set.has(c);
    },
    contains: (c) => set.has(c),
  };
}

describe("MY USER Patch Deletion, SF2 Polish & Android FAV Long-Press Drag", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("supports custom confirm/cancel labels and Escape/backdrop cancel in CustomModal.confirm", () => {
    const modal = readSrc("components/custom-modal.js");
    expect(modal).toContain("confirmLabel");
    expect(modal).toContain("cancelLabel");
    expect(modal).toContain('e.key === "Escape"');
    expect(modal).toContain("animateModalIn");
  });

  it("switches to MY_USER cleanly and triggers _refreshTouchViewGrid (not stale _syncProgramGrid)", () => {
    const tritonBtn = {
      ...makeEventTarget(),
      getAttribute: (k) => (k === "data-bank" ? "MY_USER" : null),
      classList: makeFakeClassList(),
      setAttribute: vi.fn(),
    };
    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.activeBankId = "USER_A";
    ui._refreshTouchViewGrid = vi.fn();
    ui._syncProgramGrid = vi.fn();
    ui.container = {
      querySelectorAll: (sel) => (sel === ".triton-bank-card" || sel === ".triton-bank-card[data-bank]" ? [tritonBtn] : []),
    };

    ui.bindBankButtons();
    vi.advanceTimersByTime(150);
    tritonBtn.dispatch("click", { preventDefault: vi.fn(), stopPropagation: vi.fn() });

    expect(ui.activeBankId).toBe("MY_USER");
    expect(ui._refreshTouchViewGrid).toHaveBeenCalledTimes(1);
    expect(ui._syncProgramGrid).not.toHaveBeenCalled();
  });

  it("renders MY USER hint bar, delete button, and deletable marker when activeBankId === MY_USER", () => {
    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.activeSubTab = "BROWSER";
    ui.browseMode = "BANKS";
    ui.activeBankId = "MY_USER";
    ui.favArrangeMode = false;
    ui.favoriteIds = new Set();
    ui.focusedProgramId = null;
    ui.isGridCellActive = () => false;
    ui.renderBanksOrInstrumentsRow = () => "";
    ui._getPatchIconInfo = () => ({ icon: "music", tone: "default" });
    ui._stripLeadingEmoji = (s) => s;

    const html = ui.renderTouchViewContent([
      {
        id: "user_bank:sf2_test",
        num: "U01",
        name: "My Piano",
        category: "User Imported",
        _sourceBankId: "MY_USER",
        _sourceBankLabel: "SF2/WAV",
        _userKind: "bank",
      },
    ]);

    expect(html).toContain("triton-my-user-hint");
    expect(html).toContain("is-my-user-grid");
    expect(html).toContain('data-user-deletable="1"');
    expect(html).toContain('data-delete-prog-id="user_bank:sf2_test"');
  });

  it("deletes user_bank, user_stage, and user_split items via CustomModal.confirm and falls back via selectProgramById", async () => {
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    const confirmSpy = vi.spyOn(CustomModal, "confirm").mockResolvedValue(true);
    const delBankSpy = vi.spyOn(rustBridge, "deleteUserBank").mockResolvedValue({ ok: true });
    const delPatchSpy = vi.spyOn(patchStorage, "deletePatch").mockResolvedValue(true);
    const delSplitSpy = vi.spyOn(splitPresetStore, "deletePreset").mockReturnValue(true);

    const items = [
      { id: "user_bank:b1", name: "Bank 1", _sourceBankLabel: "SF2/WAV", _userKind: "bank" },
      { id: "user_stage:s1", name: "Combi 1", _sourceBankLabel: "MY COMBI", _userKind: "stage_combi" },
      { id: "user_split:p1", name: "Split 1", _sourceBankLabel: "MY SPLIT", _userKind: "split" },
    ];
    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.activeProg = { id: "user_bank:b1" };
    ui._userStagePatches = [{ id: "s1", name: "Combi 1" }];
    ui.favoriteIds = new Set(["user_bank:b1"]);
    ui.favoriteOrder = ["user_bank:b1"];
    ui._saveFavorites = vi.fn();
    ui.selectProgramById = vi.fn();
    ui._refreshMyUserBank = vi.fn().mockResolvedValue(undefined);
    ui.render = vi.fn();
    ui._findMyUserProgramById = (id) => items.find((i) => i.id === id) || null;

    expect(await ui._confirmAndDeleteMyUserProgram("user_bank:b1")).toBe(true);
    expect(confirmSpy).toHaveBeenCalledWith(
      "Delete Patch?",
      expect.stringContaining("Imported SF2/WAV"),
      expect.objectContaining({ confirmLabel: "DELETE" }),
    );
    expect(delBankSpy).toHaveBeenCalledWith("b1");
    expect(ui.selectProgramById).toHaveBeenCalledTimes(1);
    expect(ui.favoriteIds.has("user_bank:b1")).toBe(false);

    expect(await ui._confirmAndDeleteMyUserProgram("user_stage:s1")).toBe(true);
    expect(delPatchSpy).toHaveBeenCalledWith("s1");

    expect(await ui._confirmAndDeleteMyUserProgram("user_split:p1")).toBe(true);
    expect(delSplitSpy).toHaveBeenCalledWith("p1");
  });

  it("switches Triton console to MY_USER and clears cell cache on SF2/WAV import", () => {
    const importModal = readSrc("components/user-sound-import-modal.js");
    expect(importModal).toContain('triton.activeBankId = "MY_USER"');
    expect(importModal).toContain("triton._gridCellCache = null;");
    expect(importModal).toContain('localStorage.setItem("soundgig_triton_active_bank", "MY_USER")');
  });

  it("handles MY USER 500ms touch hold deletion even when bound while inactive", () => {
    const fakeWin = makeEventTarget();
    vi.stubGlobal("window", fakeWin);
    const cell = {
      classList: makeFakeClassList(),
      getAttribute: (k) => (k === "data-prog-id" ? "user_stage:s1" : null),
    };
    const grid = {
      ...makeEventTarget(),
      classList: makeFakeClassList(), // initially NOT is-my-user-grid
      contains: (el) => el === cell,
    };
    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.browseMode = "BANKS";
    ui.activeBankId = "USER_A";
    ui._confirmAndDeleteMyUserProgram = vi.fn().mockResolvedValue(true);

    ui._bindMyUserDeleteGestures(grid);
    // User switches to MY_USER later
    ui.activeBankId = "MY_USER";
    grid.classList.add("is-my-user-grid");

    grid.dispatch("touchstart", {
      touches: [{ identifier: 7, clientX: 50, clientY: 50 }],
      changedTouches: [{ identifier: 7, clientX: 50, clientY: 50 }],
      target: { closest: (sel) => (sel.includes("data-user-deletable") ? cell : null) },
    });
    expect(cell.classList.contains("is-hold-deleting")).toBe(true);

    vi.advanceTimersByTime(510);
    expect(ui._confirmAndDeleteMyUserProgram).toHaveBeenCalledWith("user_stage:s1");
  });

  it("enables Android touch long-press drag-and-drop on FAV cards (350ms hold, prevents scroll only when dragging, cancels on >10px swipe)", () => {
    const fakeWin = makeEventTarget();
    const ghostEl = {
      className: "",
      style: {},
      append: vi.fn(),
      parentNode: { removeChild: vi.fn() },
    };
    const cellA = {
      classList: makeFakeClassList(),
      getAttribute: (k) => (k === "data-prog-id" ? "A001" : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 120, height: 48 }),
      querySelector: () => ({ textContent: "Piano A" }),
    };
    const cellB = {
      classList: makeFakeClassList(),
      getAttribute: (k) => (k === "data-prog-id" ? "A002" : null),
      getBoundingClientRect: () => ({ left: 0, top: 60, width: 120, height: 48 }),
      querySelector: () => ({ textContent: "Piano B" }),
    };
    const grid = {
      ...makeEventTarget(),
      classList: makeFakeClassList(["is-fav-grid"]),
      contains: (el) => el === cellA || el === cellB,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 400, bottom: 400 }),
      scrollTop: 0,
    };

    vi.stubGlobal("window", fakeWin);
    vi.stubGlobal("document", {
      createElement: () => ({ ...ghostEl, style: {}, append: vi.fn() }),
      body: { appendChild: vi.fn() },
      elementFromPoint: () => ({ closest: () => cellB }),
    });

    const ui = Object.create(TritonWorkstationUI.prototype);
    ui.browseMode = "FAV";
    ui.favArrangeMode = false;
    ui.getOrderedFavoriteIds = () => ["A001", "A002"];
    ui.reorderFavorite = vi.fn(() => true);
    ui._refreshTouchViewGrid = vi.fn();

    ui._bindFavPointerDrag(grid);

    // 1. Immediate >10px swipe cancels hold cleanly without preventDefault
    const swipePrevent = vi.fn();
    grid.dispatch("touchstart", {
      touches: [{ identifier: 1, clientX: 20, clientY: 20 }],
      changedTouches: [{ identifier: 1, clientX: 20, clientY: 20 }],
      target: { closest: (sel) => (sel === ".triton-prog-cell" ? cellA : null) },
    });
    fakeWin.dispatch("touchmove", {
      changedTouches: [{ identifier: 1, clientX: 20, clientY: 50 }],
      touches: [{ identifier: 1, clientX: 20, clientY: 50 }],
      cancelable: true,
      preventDefault: swipePrevent,
    });
    vi.advanceTimersByTime(400);
    expect(swipePrevent).not.toHaveBeenCalled();
    expect(ui.reorderFavorite).not.toHaveBeenCalled();

    // 2. 350ms hold enters drag mode, calls preventDefault on touchmove, and reorders on touchend
    const dragPrevent = vi.fn();
    grid.dispatch("touchstart", {
      touches: [{ identifier: 2, clientX: 20, clientY: 20 }],
      changedTouches: [{ identifier: 2, clientX: 20, clientY: 20 }],
      target: { closest: (sel) => (sel === ".triton-prog-cell" ? cellA : null) },
    });
    vi.advanceTimersByTime(360);
    expect(grid.classList.contains("is-fav-dragging-active")).toBe(true);

    fakeWin.dispatch("touchmove", {
      changedTouches: [{ identifier: 2, clientX: 20, clientY: 80 }],
      touches: [{ identifier: 2, clientX: 20, clientY: 80 }],
      cancelable: true,
      preventDefault: dragPrevent,
    });
    expect(dragPrevent).toHaveBeenCalledTimes(1);

    fakeWin.dispatch("touchend", {
      changedTouches: [{ identifier: 2, clientX: 20, clientY: 80 }],
      touches: [],
    });
    expect(ui.reorderFavorite).toHaveBeenCalledWith("A001", "A002");
    expect(ui._refreshTouchViewGrid).toHaveBeenCalledTimes(1);
  });
});
