import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (relative) => {
  for (const base of [root, path.join(root, "..")]) {
    try {
      return readFileSync(path.join(base, relative), "utf8");
    } catch (e) {
      // Try the next base.
    }
  }
  throw new Error(`Unable to read ${relative}`);
};

describe("FX patch memory UI wiring", () => {
  it("exposes compact per-patch FX controls in the rack header", () => {
    const ui = read("src/components/fx-rack-ui.js");
    expect(ui).toContain('id="fx-patch-chip"');
    expect(ui).toContain('id="fx-power-btn"');
    expect(ui).toContain('id="fx-reset-btn"');
    expect(ui).toContain('id="fx-save-btn"');
    expect(ui).toContain('id="fx-recall-btn"');
    expect(ui).toContain("FxPatchMemoryController");
    expect(ui).toContain("getComponent(\"tritonConsole\")");
  });

  it("exposes saved-version history without adding tags or favorites", () => {
    const ui = read("src/components/fx-rack-ui.js");
    const memory = read("src/storage/fx-patch-memory.js");
    expect(ui).toContain('id="fx-history-panel"');
    expect(ui).toContain('id="fx-update-btn"');
    expect(ui).toContain("snapshot.effects");
    expect(ui).toContain("CustomModal.confirm");
    expect(ui).toContain("restoreHistory");
    expect(ui).toContain("updateHistory");
    expect(ui).toContain("renameHistory");
    expect(ui).toContain("setHistoryRetained");
    expect(ui).toContain("deleteHistory");
    expect(memory).not.toContain("tags");
    expect(memory).not.toMatch(/favorite/i);
  });

  it("resets full FX rack across M1, User Bank, EOS, and custom patch switches", () => {
    const triton = read("src/components/triton-workstation-ui.js");
    const rack = read("src/audio/fx-rack-manager.js");
    const custom = read("src/components/custom-patch-browser.js");
    // beginProgramFxUpdate must be used across applyIfxMfx, applyM1Program, applyYamahaEosProgram, applyUserBankProgram
    const beginCount = (triton.match(/beginProgramFxUpdate\(/g) || []).length;
    expect(beginCount).toBeGreaterThanOrEqual(4);
    expect(rack).toContain("this.onPresetChangeCallback()");
    expect(custom).toContain("beginProgramFxUpdate");
  });

  it("batches snapshot restores to one chain rebuild and one native sync", () => {
    const rack = read("src/audio/fx-rack-manager.js");
    expect(rack).toContain("beginFxStateUpdate()");
    expect(rack).toContain("endFxStateUpdate()");

    const snapshot = read("src/audio/fx-rack-snapshot.js");
    expect(snapshot).toContain("beginFxStateUpdate");
    expect(snapshot).toContain("endFxStateUpdate");
  });

  it("does not import FX memory into realtime or note paths", () => {
    const guarded = [
      "src/audio/multi-layer-engine.js",
      "src/audio/worklet/pcm-processor.js",
      "crates/soundgig-core/src/engine.rs",
    ];
    for (const file of guarded) {
      let source = "";
      try {
        source = read(file);
      } catch (e) {
        continue;
      }
      expect(source).not.toContain("fx-rack-snapshot");
      expect(source).not.toContain("fx-patch-memory");
    }
  });

  it("prevents Android touch-scroll misfires, stale knob jumps, and Combi FX key collisions", () => {
    const ui = read("src/components/fx-rack-ui.js");
    // Power buttons & FX memory bar must use click (not touchstart) so scrolling never flips effects
    expect(ui).not.toContain('btn.addEventListener("touchstart", handleToggle');
    expect(ui).not.toContain('btn.addEventListener("touchstart", handle,');
    // updateKnobVisual must persist data-val and bindKnobs must read fresh data-val on pointer start
    expect(ui).toContain('knob.setAttribute("data-val", String(clamped))');
    expect(ui).toContain("startVal = readCurrentVal()");
    // Combi / VA mode must not be hijacked by stale triton.activeProg
    expect(ui).toContain("!isCombi && !isVa && triton?.activeProg");
  });

  it("runs CI gates on stacked pull requests", () => {
    for (const workflow of [
      ".github/workflows/ci.yml",
      ".github/workflows/android.yml",
    ]) {
      const source = read(workflow);
      expect(source).toContain("pull_request:");
      expect(source).not.toMatch(/pull_request:\s*\n\s*branches:/);
    }
  });

  it("wires boot FX patch memory and registers fxRackUI at boot and on lazy FX tab init", () => {
    const app = read("src/app.js");
    expect(app).toContain("ensureBootFxPatchMemory");
    expect(app).toContain("syncActivePatchFxMemory");
    expect(app).toContain('registerComponent("fxRackUI", {');
    expect(app).toContain('registerComponent("fxRackUI", this.fxRack);');
  });
});
