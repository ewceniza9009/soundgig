import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(STUDIO_ROOT, "..");

const readRepoFile = (relPath) =>
  fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");

describe("Patch & FX Sync Contract — permanent CI guardrails", () => {
  it("keeps EngineCommand::SetFx as sole owner of live FX via SwapPatchPreserveFx in core", () => {
    const core = readRepoFile("crates/soundgig-core/src/engine.rs");
    expect(core).toContain("SwapPatchPreserveFx(Box<PatchState>)");
    expect(core).toContain("pub fn swap_patch_preserve_fx(&self, patch: PatchState)");
    const armIdx = core.indexOf("EngineCommand::SwapPatchPreserveFx(mut new_patch)");
    expect(armIdx).toBeGreaterThan(-1);
    const armBody = core.slice(armIdx, armIdx + 700);
    expect(armBody).toContain("new_patch.fx = self.patch.fx;");
    expect(armBody).toContain("DeferredDrop::Patch(old_patch)");
  });

  it("enforces swap_patch_preserve_fx and master_gain -> fx lock order in soundgig-ffi", () => {
    const ffi = readRepoFile("crates/soundgig-ffi/src/lib.rs");

    const syncStudioIdx = ffi.indexOf("pub unsafe extern \"C\" fn soundgig_sync_studio_patch");
    expect(syncStudioIdx).toBeGreaterThan(-1);
    const syncStudioEnd = ffi.indexOf("pub unsafe extern \"C\" fn soundgig_play_bank_note", syncStudioIdx);
    const syncStudioBody = ffi.slice(syncStudioIdx, syncStudioEnd);
    expect(syncStudioBody).toContain("sg.handle.swap_patch_preserve_fx(");
    expect(syncStudioBody).not.toContain("sg.handle.swap_patch(");

    for (const fnName of [
      "soundgig_set_master_volume",
      "soundgig_set_fx",
      "soundgig_set_fx_json",
    ]) {
      const fnIdx = ffi.indexOf(`pub unsafe extern "C" fn ${fnName}`);
      expect(fnIdx, `${fnName} must exist`).toBeGreaterThan(-1);
      const body = ffi.slice(fnIdx, fnIdx + 1200);
      const mgIdx = body.indexOf("master_gain.lock()");
      const fxIdx = body.indexOf("fx.lock()");
      const sendIdx = body.indexOf("sg.handle.set_fx(");
      expect(mgIdx, `${fnName} must lock master_gain`).toBeGreaterThan(-1);
      expect(fxIdx, `${fnName} must lock fx`).toBeGreaterThan(mgIdx);
      expect(sendIdx, `${fnName} must call set_fx while holding fx lock`).toBeGreaterThan(fxIdx);
    }
  });

  it("enforces swap_patch_preserve_fx, vel_low > 1, and monotonic seq in soundgig-tauri", () => {
    const tauri = readRepoFile("crates/soundgig-tauri/src/main.rs");

    expect(tauri).toContain("fn layer_has_split_bounds(layer: &SyncLayerPayload) -> bool");
    expect(tauri).toMatch(/layer\.vel_low\s*>\s*1/);
    expect(tauri).not.toMatch(/layer\.vel_low\s*>\s*0/);

    const restoreIdx = tauri.indexOf("fn restore(");
    expect(restoreIdx).toBeGreaterThan(-1);
    expect(tauri.slice(restoreIdx, restoreIdx + 800)).toContain("handle.swap_patch_preserve_fx(patch)");

    const applyIdx = tauri.indexOf("fn apply_current_patch(");
    expect(applyIdx).toBeGreaterThan(-1);
    expect(tauri.slice(applyIdx, applyIdx + 300)).toContain("handle.swap_patch_preserve_fx(patch)");

    const syncPatchIdx = tauri.indexOf("fn sg_sync_patch(");
    const syncFxIdx = tauri.indexOf("fn sg_sync_fx(");
    const setVolIdx = tauri.indexOf("fn sg_set_master_volume(");
    expect(syncPatchIdx).toBeGreaterThan(-1);
    expect(syncFxIdx).toBeGreaterThan(syncPatchIdx);
    expect(setVolIdx).toBeGreaterThan(syncFxIdx);

    const syncPatchBody = tauri.slice(syncPatchIdx, syncFxIdx);
    expect(syncPatchBody).toContain("is_monotonic_seq(seq, &mut b.last_patch_seq)");
    expect(syncPatchBody).toContain("layer_has_split_bounds");
    expect(syncPatchBody).toContain("swap_patch_preserve_fx(patch)");
    expect(syncPatchBody).not.toContain("swap_patch(patch)");

    const syncFxBody = tauri.slice(syncFxIdx, setVolIdx);
    expect(syncFxBody).toContain("is_monotonic_seq(seq, &mut b.last_fx_seq)");
  });

  it("enforces velLow > 1, monotonic seq, structured errors, and async error telemetry on Android", () => {
    const kt = readRepoFile("android/app/src/main/java/com/soundgig/app/MainActivity.kt");
    expect(kt).toMatch(/internal fun hasLayerSplitBounds[\s\S]*?velLow\s*>\s*1/);
    expect(kt).not.toMatch(/velLow\s*>\s*0/);
    expect(kt).toContain("isMonotonicSeqUpdate(seq, lastPatchSeq)");
    expect(kt).toContain("isMonotonicSeqUpdate(seq, lastFxSeq)");
    expect(kt).toContain("formatSyncPatchResult(");
    expect(kt).toContain("lastPatchLoadError");
    expect(kt).toContain('base.put("patchLoadError"');

    const cpp = readRepoFile("android/app/src/main/cpp/oboe_engine.cpp");
    const replayUserIdx = cpp.indexOf("soundgig_register_user_banks_dir(mEngine");
    const replayPatchIdx = cpp.indexOf("soundgig_sync_studio_patch(mEngine");
    expect(replayUserIdx).toBeGreaterThan(-1);
    expect(replayPatchIdx).toBeGreaterThan(replayUserIdx);
    expect(cpp).toContain("soundgig_set_performance(mEngine");
    expect(cpp).toContain("soundgig_set_arp(mEngine");
    expect(cpp).toContain("soundgig_set_drone(mEngine");
    expect(cpp).toContain("soundgig_set_cue_routing(mEngine");
    expect(cpp).toContain("bool ok = soundgig_sync_studio_patch(mEngine");
    expect(cpp).toContain("bool ok = soundgig_set_fx_json(mEngine");
  });

  it("enforces JS bridge queue/gen dedupe, telemetry error forwarding, applyPresetSync, and FX memory isolation", () => {
    const bridge = readRepoFile("studio/src/audio/rust-native-bridge.js");
    const syncFxIdx = bridge.indexOf("syncFxNow(fxRack)");
    expect(syncFxIdx).toBeGreaterThan(-1);
    const syncFxHead = bridge.slice(syncFxIdx, syncFxIdx + 200);
    expect(syncFxHead).toContain("this._fxSyncGen += 1;");
    expect(syncFxHead).toContain("this._fxQueued = false;");

    const syncPatchIdx = bridge.indexOf("syncPatchNow(mle)");
    expect(syncPatchIdx).toBeGreaterThan(-1);
    const syncPatchHead = bridge.slice(syncPatchIdx, syncPatchIdx + 200);
    expect(syncPatchHead).toContain("this._patchSyncGen += 1;");
    expect(syncPatchHead).toContain("this._patchQueued = false;");

    expect(bridge).toContain("patchLoadError");
    expect(bridge).toContain('this._emitControlError("sg_sync_patch", t.patchLoadError)');

    const fxRackMgr = readRepoFile("studio/src/audio/fx-rack-manager.js");
    expect(fxRackMgr).toContain("applyPresetSync(presetName)");
    for (const rel of [
      "studio/src/audio/multi-layer-engine.js",
      "studio/src/audio/synth-engine.js",
      "studio/src/components/demo-station.js",
    ]) {
      expect(readRepoFile(rel), `${rel} must prefer applyPresetSync`).toContain("applyPresetSync");
    }

    const fxMem = readRepoFile("studio/src/storage/fx-patch-memory.js");
    for (const prefix of ["custom:", "split:", "triton:", "va:", "combi:", "dual:", "synth:", "inst:"]) {
      expect(fxMem, `resolveFxPatchKey must isolate ${prefix}`).toContain(`\`${prefix}`);
    }
    expect(fxMem).toContain("_onCancelPendingLiveEdit?.()");

    const mle = readRepoFile("studio/src/audio/multi-layer-engine.js");
    expect(mle).toMatch(/s\.layers\.length\s*<\s*4\s*\|\|\s*s\.layers\.length\s*>\s*8/);
  });

  it("keeps the Patch & FX Sync Contract documented in canonical agent/dev docs", () => {
    expect(readRepoFile("AGENTS.md")).toContain("Patch & FX Sync Contract");
    expect(readRepoFile("docs/LLM_PROJECT_GUIDE.md")).toContain("Patch & FX Sync Contract");
    expect(readRepoFile(".opencode/skills/soundgig-implementation/SKILL.md")).toContain("Patch & FX Sync Contract");
    expect(readRepoFile("docs/ffi-invariants.md")).toContain("Patch & FX Concurrency Contract");
  });

  it("guards TritonWorkstationUI.render() against null activeProg after restored Rig/Split/Single sessions", () => {
    const triton = readRepoFile("studio/src/components/triton-workstation-ui.js");
    expect(triton).toContain("this.activeProg?.num");
    expect(triton).toContain("this.activeProg?.category");
    expect(triton).toContain("this.activeProg?.name");
    expect(triton).not.toContain("escapeHtml(this.activeProg.num)");
    expect(triton).not.toContain("escapeHtml(this.activeProg.name)");
  });

  it("preserves active patch FX on PANIC while flushing tail buffers", () => {
    const mle = readRepoFile("studio/src/audio/multi-layer-engine.js");
    const panicIdx = mle.indexOf("  panic() {");
    expect(panicIdx).toBeGreaterThan(-1);
    const panicBody = mle.slice(panicIdx, panicIdx + 3200);
    expect(panicBody).toContain("audioCore.fxRack.delay?.flush?.()");
    expect(panicBody).toContain("audioCore.fxRack.dubEcho?.flush?.()");
    expect(panicBody).not.toContain("resetAllEffects()");
    expect(panicBody).not.toContain("fx.setBypass(true)");
  });
});
