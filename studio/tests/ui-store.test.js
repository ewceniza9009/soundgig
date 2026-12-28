import { describe, expect, it, vi } from "vitest";
import { createMediaDeckUiStore, createSetlistUiStore, UiStore } from "../src/state/ui-store.js";

describe("UiStore (Typed Zero-Dependency State Store)", () => {
  it("notifies subscribers only when values actually change", () => {
    const store = new UiStore({ count: 0, label: "idle" });
    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    expect(store.set({ count: 0 })).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    expect(store.set({ count: 1 })).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ count: 1, label: "idle" }, { count: 0, label: "idle" });

    unsub();
    expect(store.set({ count: 2 })).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("supports functional update() and reset()", () => {
    const store = createSetlistUiStore();
    expect(store.get()).toEqual({
      isOpen: false,
      editMode: false,
      activeTab: "chart",
      activeSongIndex: 0,
      isGeneratingAi: false,
    });

    store.update((s) => ({
      isOpen: true,
      editMode: true,
      activeTab: "rig",
      activeSongIndex: s.activeSongIndex + 2,
    }));
    expect(store.get().activeSongIndex).toBe(2);
    expect(store.get().activeTab).toBe("rig");

    expect(store.reset()).toBe(true);
    expect(store.get().isOpen).toBe(false);
    expect(store.get().activeTab).toBe("chart");
  });

  it("manages Media Deck folder and portrait expanded state cleanly", () => {
    const deck = createMediaDeckUiStore({ activeFolder: "backing" });
    expect(deck.get().activeFolder).toBe("backing");
    expect(deck.get().portraitExpanded).toBe(false);

    deck.set({ portraitExpanded: true, linkedTrackId: "trk-01" });
    expect(deck.get()).toEqual({
      activeFolder: "backing",
      portraitExpanded: true,
      linkedTrackId: "trk-01",
    });
  });
});
