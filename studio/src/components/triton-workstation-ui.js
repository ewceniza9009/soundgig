/**
 * KORG TRITON TouchView Workstation Console
 * Replicates the authentic Korg Triton Classic hardware workstation UI:
 * Brushed silver chassis, Realtime Controls 1-4, Bank Selectors (A, B, C, D, Factory, EXB-PCM),
 * 4-column TouchView Program Grid, and the full IFX/MFX effects routing matrix.
 */

import { TRITON_BANKS, Y_EOS_PRESET_LEVELS } from "../triton/triton-soundbanks.js";
import {
  CANONICAL_SOLO_BANK_IDS,
  INSTRUMENT_CATEGORIES,
  classifyPatchInstrument,
  isValidInstrumentCategory,
  normalizeInstrumentCategoryKey,
} from "../triton/instrument-categories.js";
import { resolveTritonProgram } from "../triton/combi-timbres.js";
import { synthEngine } from "../audio/synth-engine.js";
import { audioCore } from "../audio/audio-core.js";
import { applyCustomPatchFx } from "../audio/fx-rack-snapshot.js";
import {
  multiLayerEngine,
  COMBI_PRESETS,
  getTimbreDisplayName,
  getUserBanks,
  unregisterUserBank,
} from "../audio/multi-layer-engine.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import { patchStorage } from "../storage/patch-storage-manager.js";
import { splitPresetStore } from "../storage/split-preset-store.js";
import { arpeggiator, ARP_RATES } from "../audio/arpeggiator.js";
import { HD_SOUNDBANKS } from "../audio/soundbanks.js";
import { announceStatus } from "../utils/keyboard-note-helper.js";
import { escapeHtml, escapeAttr } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import { renderAdsrCurveSvg } from "../utils/fx-curve-svg.js";
import {
  animateDragLift,
  animateDrawerIn,
  animateDrawerOut,
  animateFavPop,
  animateGridDirectionalSweep,
  animateGridRipple,
  animateLcdSwap,
  animateRibbonFan,
  animateTabIconPop,
  animateTritonSubTab,
  syncSlidingTabIndicator,
} from "../utils/motion.js";
import {
  expandPatchSearchTerms,
  getPatchTone,
  getPatchToneIcon,
  highlightMatchHtml,
  shouldAutoFocusSearchInput,
} from "../utils/search-ui.js";
import { CustomModal } from "./custom-modal.js";
import { userSoundImportModal } from "./user-sound-import-modal.js";
import { getComponent } from "./component-registry.js";
import {
  notifyLiveFxEdit,
  syncActivePatchFxMemory,
} from "../storage/fx-patch-memory-runtime.js";
import { recordSessionEvent } from "../storage/session-timeline.js";

const TRITON_SUBTAB_KEY = "soundgig_triton_active_subtab";
const EASY_EDIT_STORAGE_KEY = "soundgig_easy_edit_v1";
const VALID_TRITON_SUBTABS = new Set(["BROWSER", "EASY", "IFX/MFX", "ARP"]);
const EASY_EDIT_FIELDS = ["cutoff", "Q", "attack", "decay", "sustain", "release"];

export class TritonWorkstationUI {
  constructor(containerId, skipEngineBoot = false) {
    this.container = document.getElementById(containerId);

    // Restore saved active bank and program from localStorage if available
    let savedBank = "USER_A";
    let savedProgId = null;
    try {
      savedBank = localStorage.getItem("soundgig_triton_active_bank") || "USER_A";
      savedProgId = localStorage.getItem("soundgig_triton_active_prog_id");
    } catch (e) {}

    // Map legacy bank IDs to consolidated 7 workstation bank IDs
    const LEGACY_BANK_MAP = {
      USER_B: "EDM_CLUB",
      USER_C: "EDM_CLUB",
      USER_D: "EDM_CLUB",
      USER_E: "Y_EOS",
      GENUINE_SAX: "KORG_M1",
      HUMAN_VOX: "CINEMATIC_FX",
      WEIRD_FX: "CINEMATIC_FX",
      DJ_CINEMATIC: "CINEMATIC_FX",
      NATURE: "CINEMATIC_FX",
    };
    if (LEGACY_BANK_MAP[savedBank]) {
      savedBank = LEGACY_BANK_MAP[savedBank];
    }

    // Verify savedBank exists in TRITON_BANKS or is COMBI / MY_USER
    if (savedBank !== "COMBI" && savedBank !== "MY_USER" && !TRITON_BANKS[savedBank]) {
      savedBank = "USER_A";
    }

    this.activeBankId = savedBank;
    this._userStagePatches = [];
    this._userStagePatchesLoaded = false;
    if (typeof window !== "undefined") {
      this._refreshMyUserHandler = () => this._refreshMyUserBank();
      window.addEventListener("sg-user-patches-changed", this._refreshMyUserHandler);
      window.addEventListener("sg-user-banks-changed", this._refreshMyUserHandler);
      window.addEventListener("sg-split-presets-changed", this._refreshMyUserHandler);
    }
    let savedSubTab = "BROWSER";
    try {
      const storedTab = localStorage.getItem(TRITON_SUBTAB_KEY);
      if (storedTab && VALID_TRITON_SUBTABS.has(storedTab)) {
        savedSubTab = storedTab;
      }
    } catch (_e) {}
    this.activeSubTab = savedSubTab; // 'BROWSER', 'EASY', 'IFX/MFX', 'ARP'
    this._easyEditSaveTimer = null;

    let savedBrowseMode = "BANKS";
    let savedInstrumentCat = "grand_piano";
    try {
      const storedMode = localStorage.getItem("soundgig_triton_browse_mode");
      if (storedMode === "BANKS" || storedMode === "INSTRUMENTS" || storedMode === "FAV") {
        savedBrowseMode = storedMode;
      }
      const storedInstCat = localStorage.getItem("soundgig_triton_active_instrument_cat");
      if (isValidInstrumentCategory(storedInstCat)) {
        savedInstrumentCat = storedInstCat;
      }
    } catch (_e) {}
    this.browseMode = savedBrowseMode;
    this.favoriteIds = this._loadFavorites();
    this.favArrangeMode = false;
    this._lastMovedFavId = null;
    this._suppressNextGridClick = false;
    this.activeInstrumentCat = savedInstrumentCat;

    // Find initial program strictly respecting savedBank
    let initialProg = null;
    if (savedBank === "COMBI") {
      if (savedProgId && COMBI_PRESETS[savedProgId]) {
        initialProg = COMBI_PRESETS[savedProgId];
      } else {
        initialProg = Object.values(COMBI_PRESETS)[0];
      }
    } else if (TRITON_BANKS[savedBank]) {
      const bankProgs = TRITON_BANKS[savedBank].programs || [];
      if (savedProgId) {
        initialProg = bankProgs.find(p => p.id === savedProgId);
      }
      if (!initialProg && bankProgs.length > 0) {
        initialProg = bankProgs[0];
      }
    }

    if (!initialProg) {
      initialProg = TRITON_BANKS.USER_A.programs[29];
      this.activeBankId = "USER_A";
    }

    this.activeProg = initialProg;
    this._restoreEasyEditForProg(initialProg);
    this.focusedProgramId = initialProg.id;
    this._pendingSpaceProgramCell = null;
    this._persistSelection();
    this.searchQuery = "";

    // When booting from a restored session, reconcile activeProg with the engine
    // so a stale localStorage triton prog id never hijacks the restored Rig/Split/Combi FX key.
    if (skipEngineBoot) {
      if (multiLayerEngine.isSplitMode) {
        this.activeProg = null;
      } else if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
        this.activeProg = multiLayerEngine.activeCombi;
      } else if (multiLayerEngine.isTritonVaMode && multiLayerEngine.activeTritonVaProg) {
        this.activeProg = multiLayerEngine.activeTritonVaProg;
      } else if (!multiLayerEngine.isCombiMode && multiLayerEngine.activeSingleInst && initialProg) {
        const resolvedInit = resolveTritonProgram(initialProg);
        const initInstKey =
          (resolvedInit?.type === "pcm" ? resolvedInit.instKey : null) ||
          initialProg.instId ||
          null;
        const canonicalInit =
          initInstKey && typeof multiLayerEngine.resolveBankKey === "function"
            ? multiLayerEngine.resolveBankKey(initInstKey)
            : initInstKey;
        const canonicalActive =
          typeof multiLayerEngine.resolveBankKey === "function"
            ? multiLayerEngine.resolveBankKey(multiLayerEngine.activeSingleInst)
            : multiLayerEngine.activeSingleInst;
        if (!canonicalInit || canonicalInit !== canonicalActive) {
          this.activeProg = null;
        }
      }
    }

    this.render();
    if (typeof window !== "undefined") {
      this._refreshMyUserBank(true);
    }
    if (skipEngineBoot && !this.activeProg) {
      this.syncLcdFromRigSelection();
    } else if (!skipEngineBoot) {
      if (this.isCombiBank() && this.activeProg) {
        multiLayerEngine.setCombiPreset(this.activeProg.id);
      } else if (this.activeProg) {
        this.applyTritonProgram(this.activeProg);
      }
    }

    multiLayerEngine.addLayerChangeListener(() => {
      this.syncActiveProgramFromEngine();
    });
  }

  _loadRecentProgs() {
    try {
      const raw = localStorage.getItem("soundgig_recent_progs_v1");
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x) => x && typeof x.id === "string" && typeof x.name === "string").slice(0, 8)
        : [];
    } catch (_e) {
      return [];
    }
  }

  _recordRecentProg(prog) {
    if (!prog?.id || !prog?.name) return;
    const prev = this._loadRecentProgs().filter((x) => x.id !== prog.id);
    const next = [{ id: prog.id, name: prog.name }, ...prev].slice(0, 8);
    try {
      localStorage.setItem("soundgig_recent_progs_v1", JSON.stringify(next));
      const counts = JSON.parse(localStorage.getItem("soundgig_patch_use_counts_v1") || "{}");
      counts[prog.id] = Math.min(100000, (Number(counts[prog.id]) || 0) + 1);
      localStorage.setItem("soundgig_patch_use_counts_v1", JSON.stringify(counts));
    } catch (_e) {}
  }

  _persistSelection() {
    try {
      if (this.activeBankId) {
        localStorage.setItem("soundgig_triton_active_bank", this.activeBankId);
      }
      if (this.activeProg && this.activeProg.id) {
        localStorage.setItem("soundgig_triton_active_prog_id", this.activeProg.id);
      }
    } catch (e) {}
  }

  syncActiveProgramFromEngine() {
    if (this.activeSubTab !== "BROWSER") return;
    if (this._suppressAutoBankSwitch) return;

    // 1. Combi Mode
    if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      const combiProg = multiLayerEngine.activeCombi;
      if (!this.activeProg || this.activeBankId === "COMBI") {
        this.activeProg = combiProg;
      }
      if (this.activeProg) {
        this.updateLcdAndGridHighlight(
          this.activeProg.id,
          this.activeProg.name,
          this.activeBankId === "COMBI" ? "BANK: COMBI" : `BANK: ${this.activeBankId.replace("_", " ")} ${this.activeProg.num || ""}`,
          `CATEGORY: ${(this.activeProg.category || "COMBI").toUpperCase()}`
        );
      }
      return;
    }

    // 2. Triton Virtual Analog (VA) Mode
    if (multiLayerEngine.isTritonVaMode && multiLayerEngine.activeTritonVaProg) {
      const prog = multiLayerEngine.activeTritonVaProg;
      this.activeProg = prog;
      this.updateLcdAndGridHighlight(
        prog.id,
        prog.name,
        `BANK: ${this.activeBankId.replace("_", " ")} ${prog.num || ""}`,
        `CATEGORY: ${(prog.category || "").toUpperCase()}`
      );
      return;
    }

    // 3. Single Instrument / Dedicated PCM Mode
    if (multiLayerEngine.activeSingleInst) {
      this.syncLcdFromRigSelection();
    }
  }

  updateLcdAndGridHighlight(progId, title, bankStr, catStr) {
    const lcdTitle = document.getElementById("triton-lcd-title");
    const lcdBankCat = document.getElementById("triton-lcd-bank-cat");
    const lcdCat = document.getElementById("triton-lcd-category");
    const prevTitle = lcdTitle?.innerText;
    if (lcdTitle && title) {
      lcdTitle.innerText = title;
      if (prevTitle !== title) animateLcdSwap(lcdTitle);
    }
    if (lcdBankCat && bankStr) lcdBankCat.innerText = bankStr.startsWith("BANK:") ? bankStr : `BANK: ${bankStr}`;
    if (lcdCat && catStr) lcdCat.innerText = catStr.startsWith("CATEGORY:") ? catStr : `CATEGORY: ${catStr.toUpperCase()}`;

    if (this.container) {
      this.container.querySelectorAll(".triton-bank-card[data-bank]").forEach(b => {
        const active = b.getAttribute("data-bank") === this.activeBankId;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      this.container.querySelectorAll(".triton-inst-card[data-inst-cat]").forEach(b => {
        const active = b.getAttribute("data-inst-cat") === this.activeInstrumentCat;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      this.container.querySelectorAll(".triton-prog-cell").forEach(c => {
        const match = c.getAttribute("data-prog-id") === progId;
        c.classList.toggle("active", match);
        c.setAttribute("aria-pressed", match ? "true" : "false");
      });
    }
  }

  /**
   * Called when a rig slot / HUD picker loads a preset outside the Triton
   * console: updates the LCD preset description to the loaded sound and
   * CLEARS the browse grid highlight so no stale program cell stays selected.
   */
  syncLcdFromRigSelection() {
    let name = null;
    let bankStr = "BANK: RIG";
    let catStr = null;
    if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      name = multiLayerEngine.activeCombi.name || multiLayerEngine.activeCombi.id;
      bankStr = "BANK: COMBI";
      catStr = multiLayerEngine.activeCombi.category || "COMBI";
    } else if (multiLayerEngine.isSplitMode) {
      name = "SPLIT MODE";
      bankStr = "BANK: SPLIT";
      catStr = "SPLIT";
    } else if (multiLayerEngine.activeSingleInst) {
      const meta = HD_SOUNDBANKS[multiLayerEngine.activeSingleInst];
      name = meta?.name || multiLayerEngine.activeSingleInst;
      bankStr = "BANK: RIG";
      catStr = meta?.category || "";
    }
    if (!name) return;

    const lcdTitle = document.getElementById("triton-lcd-title");
    const lcdBankCat = document.getElementById("triton-lcd-bank-cat");
    const lcdCat = document.getElementById("triton-lcd-category");
    const prevTitle = lcdTitle?.innerText;
    if (lcdTitle && name) {
      lcdTitle.innerText = name;
      if (prevTitle !== name) animateLcdSwap(lcdTitle);
    }
    if (lcdBankCat && bankStr) lcdBankCat.innerText = bankStr;
    if (lcdCat && catStr) lcdCat.innerText = `CATEGORY: ${String(catStr).toUpperCase()}`;

    // Rig presets are not Triton programs — clear the browse grid highlight so
    // no stale program cell stays lit in the BROWSE bank.
    if (this.container) {
      this.container.querySelectorAll(".triton-prog-cell").forEach(c => {
        c.classList.remove("active");
        c.setAttribute("aria-pressed", "false");
      });
    }
  }

  isCombiBank() {
    return this.activeBankId === "COMBI";
  }

  isGridCellActive(p) {
    if (this.isCombiBank()) {
      if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
        return multiLayerEngine.activeCombi.id === p.id;
      }
    }
    return this.activeProg && this.activeProg.id === p.id;
  }

  _getAllCanonicalProgramsWithSource() {
    const items = [];
    const seenIds = new Set();
    for (const bankId of CANONICAL_SOLO_BANK_IDS) {
      const bank = TRITON_BANKS[bankId];
      if (!bank?.programs) continue;
      const bankLabel = bankId.replace("_", " ");
      for (const p of bank.programs) {
        if (!p?.id || seenIds.has(p.id)) continue;
        seenIds.add(p.id);
        items.push({
          ...p,
          _sourceBankId: bankId,
          _sourceBankLabel: bankLabel,
          _instrumentCat: classifyPatchInstrument({
            ...p,
            bankId,
          }),
        });
      }
    }
    Object.values(COMBI_PRESETS).forEach((c, i) => {
      if (!c?.id || seenIds.has(c.id)) return;
      seenIds.add(c.id);
      items.push({
        ...c,
        num: String(i + 1).padStart(3, "0"),
        _sourceBankId: "COMBI",
        _sourceBankLabel: "COMBI",
        _instrumentCat: "layered",
      });
    });
    return items;
  }

  _loadFavorites() {
    try {
      const raw = localStorage.getItem("soundgig_favorite_programs_v1");
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? new Set(parsed.filter((x) => typeof x === "string" && x.length > 0))
        : new Set();
    } catch {
      return new Set();
    }
  }

  _saveFavorites() {
    try {
      localStorage.setItem(
        "soundgig_favorite_programs_v1",
        JSON.stringify(Array.from(this.favoriteIds || [])),
      );
    } catch {
      // Ignore quota/storage errors
    }
  }

  toggleFavorite(progId) {
    if (!progId) return false;
    if (!this.favoriteIds) this.favoriteIds = this._loadFavorites();
    const next = !this.favoriteIds.has(progId);
    if (next) this.favoriteIds.add(progId);
    else this.favoriteIds.delete(progId);
    this._saveFavorites();
    return next;
  }

  getOrderedFavoriteIds() {
    if (!this.favoriteIds) this.favoriteIds = this._loadFavorites();
    return Array.from(this.favoriteIds);
  }

  moveFavorite(progId, delta) {
    if (!progId || !delta) return false;
    const order = this.getOrderedFavoriteIds();
    const idx = order.indexOf(progId);
    if (idx === -1) return false;
    const targetIdx = idx + (delta > 0 ? 1 : -1);
    if (targetIdx < 0 || targetIdx >= order.length) return false;
    order.splice(idx, 1);
    order.splice(targetIdx, 0, progId);
    this.favoriteIds = new Set(order);
    this._lastMovedFavId = progId;
    this._saveFavorites();
    return true;
  }

  reorderFavorite(sourceId, targetId) {
    if (!sourceId || !targetId || sourceId === targetId) return false;
    const order = this.getOrderedFavoriteIds();
    const fromIdx = order.indexOf(sourceId);
    const toIdx = order.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return false;
    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, sourceId);
    this.favoriteIds = new Set(order);
    this._lastMovedFavId = sourceId;
    this._saveFavorites();
    return true;
  }

  // Normalized grid list for the active bank or instrument category (unfiltered by search modal)
  getGridPrograms() {
    if (this.browseMode === "FAV") {
      const favOrder = this.getOrderedFavoriteIds();
      if (favOrder.length === 0) return [];
      const byId = new Map();
      for (const p of this._getAllCanonicalProgramsWithSource()) {
        if (!byId.has(p.id)) byId.set(p.id, p);
      }
      for (const p of this.getMyUserPrograms()) {
        if (!byId.has(p.id)) byId.set(p.id, p);
      }
      return favOrder.map((id) => byId.get(id)).filter(Boolean);
    }
    if (this.browseMode === "INSTRUMENTS") {
      const targetCat = isValidInstrumentCategory(this.activeInstrumentCat)
        ? this.activeInstrumentCat
        : "grand_piano";
      return this._getAllCanonicalProgramsWithSource().filter(
        p => p._instrumentCat === targetCat
      );
    }
    if (this.activeBankId === "MY_USER") {
      return this.getMyUserPrograms();
    }
    if (this.isCombiBank()) {
      return Object.values(COMBI_PRESETS).map((c, i) => ({
        ...c,
        num: String(i + 1).padStart(3, "0"),
      }));
    }
    const currentBank = TRITON_BANKS[this.activeBankId] || TRITON_BANKS.USER_A;
    return currentBank.programs || [];
  }

  async _refreshMyUserBank(rerenderIfActive = true) {
    try {
      const patches = await patchStorage.getAllPatches();
      this._userStagePatches = Array.isArray(patches) ? patches : [];
      this._userStagePatchesLoaded = true;
    } catch (_e) {
      if (!Array.isArray(this._userStagePatches)) {
        this._userStagePatches = [];
      }
    }
    if (
      rerenderIfActive &&
      this.container &&
      (this.activeBankId === "MY_USER" || this.browseMode === "FAV")
    ) {
      this._gridCellCache = null;
      this.render();
    }
  }

  getMyUserPrograms() {
    const out = [];
    let idx = 1;
    const nextNum = () => `U${String(idx++).padStart(2, "0")}`;

    for (const p of this._userStagePatches || []) {
      if (!p || !p.id) continue;
      out.push({
        id: `user_stage:${p.id}`,
        num: nextNum(),
        name: p.name || "Custom Combi",
        category: "My Combi",
        _sourceBankId: "MY_USER",
        _sourceBankLabel: "MY COMBI",
        _userKind: "stage_combi",
        _payload: p,
      });
    }

    const splits = splitPresetStore?.getAll?.() || [];
    for (const s of splits) {
      if (!s || !s.id) continue;
      out.push({
        id: `user_split:${s.id}`,
        num: nextNum(),
        name: s.name || "Saved Split",
        category: "My Split",
        _sourceBankId: "MY_USER",
        _sourceBankLabel: "MY SPLIT",
        _userKind: "split",
        _payload: s,
      });
    }

    const banks = getUserBanks?.() || [];
    for (const b of banks) {
      if (!b || !b.id) continue;
      out.push({
        id: `user_bank:${b.id}`,
        num: nextNum(),
        name: b.name || b.id,
        category: "User Imported",
        _sourceBankId: "MY_USER",
        _sourceBankLabel: "SF2/WAV",
        _userKind: "bank",
        _payload: b,
      });
    }
    return out;
  }

  _findMyUserProgramById(progId) {
    if (
      typeof progId !== "string" ||
      (!progId.startsWith("user_stage:") &&
        !progId.startsWith("user_split:") &&
        !progId.startsWith("user_bank:"))
    ) {
      return null;
    }
    return this.getMyUserPrograms().find((p) => p.id === progId) || null;
  }

  render() {
    if (!this.container) return;

    const programs = this.getGridPrograms();

    this.container.innerHTML = `
      <div class="triton-hardware-chassis">
        <!-- Triton Top Header Bar -->
        <div class="triton-top-header">
          <div class="korg-badge">
            <span class="korg-logo-text">SOUNDGIG</span>
            <span class="korg-dev-credit">EWCENIZA EDITION</span>
          </div>

          <!-- Realtime Controls 1-4 -->
          <div class="triton-realtime-bay">
            <span class="rt-bay-label">REALTIME CONTROLS</span>
            <div class="rt-knobs-row">
              <div class="rt-knob-unit">
                <span class="rt-knob-num">1</span>
                <div class="triton-silver-knob" data-knob="cutoff" title="Filter Cutoff">
                  <div class="knob-cap"><div class="knob-notch"></div></div>
                </div>
                <span class="rt-label">CUTOFF</span>
              </div>
              <div class="rt-knob-unit">
                <span class="rt-knob-num">2</span>
                <div class="triton-silver-knob" data-knob="resonance" title="Filter Resonance">
                  <div class="knob-cap"><div class="knob-notch"></div></div>
                </div>
                <span class="rt-label">RESO</span>
              </div>
              <div class="rt-knob-unit">
                <span class="rt-knob-num">3</span>
                <div class="triton-silver-knob" data-knob="eg-int" title="EG Intensity / Attack">
                  <div class="knob-cap"><div class="knob-notch"></div></div>
                </div>
                <span class="rt-label">EG INT</span>
              </div>
              <div class="rt-knob-unit">
                <span class="rt-knob-num">4</span>
                <div class="triton-silver-knob" data-knob="fx-depth" title="Master FX Depth">
                  <div class="knob-cap"><div class="knob-notch"></div></div>
                </div>
                <span class="rt-label">ASSIGN (FX)</span>
              </div>
            </div>
          </div>

          <!-- Triton Blue LCD Display -->
          <div class="triton-lcd-display">
            <div class="lcd-meta-row">
              <span class="lcd-badge">PROG</span>
              <span class="lcd-arp-indicator">● SYNC (ARP)</span>
              <span class="lcd-bank-cat" id="triton-lcd-bank-cat">BANK: ${escapeHtml(this.activeBankId.replace("_", " "))} ${escapeHtml(this.activeProg?.num || "")}</span>
              <span class="lcd-cat-label" id="triton-lcd-category">CATEGORY: ${escapeHtml(String(this.activeProg?.category || "").toUpperCase())}</span>
            </div>
            <div class="lcd-main-title" id="triton-lcd-title">${escapeHtml(this.activeProg?.name || multiLayerEngine.activeCombi?.name || (multiLayerEngine.isSplitMode ? "SPLIT MODE" : (HD_SOUNDBANKS[multiLayerEngine.activeSingleInst]?.name || multiLayerEngine.activeSingleInst || "SoundGig Studio")))}</div>
          </div>

          <!-- Triton Logo & Workstation Branding -->
          <div class="triton-brand-badge">
            <div class="workstation-tag">MUSIC WORKSTATION</div>
            <div class="triton-hero-text">ELITE</div>
          </div>
        </div>

        <!-- TouchView Sub-Tab Bar -->
        <div class="triton-subtab-bar">
          <div class="nav-cluster-left">
            <button class="triton-subtab ${this.activeSubTab === "BROWSER" ? "active" : ""}" data-tab="BROWSER">BROWSE</button>
            <button class="triton-subtab ${this.activeSubTab === "EASY" ? "active" : ""}" data-tab="EASY">EASY EDIT</button>
            <button class="triton-subtab ${this.activeSubTab === "IFX/MFX" ? "active" : ""}" data-tab="IFX/MFX">IFX / MFX</button>
            <button class="triton-subtab ${this.activeSubTab === "ARP" ? "active" : ""}" data-tab="ARP">ARP</button>
          </div>
          <div class="nav-cluster-right">
            <div class="triton-browse-mode-toggle" role="group" aria-label="Patch browse grouping">
              <button type="button" class="triton-mode-btn ${this.browseMode === "BANKS" ? "active" : ""}" data-browse-mode="BANKS" aria-pressed="${this.browseMode === "BANKS" ? "true" : "false"}">BANKS</button>
              <button type="button" class="triton-mode-btn ${this.browseMode === "INSTRUMENTS" ? "active" : ""}" data-browse-mode="INSTRUMENTS" aria-pressed="${this.browseMode === "INSTRUMENTS" ? "true" : "false"}">INSTRUMENTS</button>
              <button type="button" class="triton-mode-btn ${this.browseMode === "FAV" ? "active" : ""}" data-browse-mode="FAV" aria-pressed="${this.browseMode === "FAV" ? "true" : "false"}" title="Pinned Favorite Patches">${sgIcon("spark", 10)} FAV</button>
            </div>
            <button type="button" class="triton-search-trigger" id="triton-search-trigger" aria-label="Search all patches across banks" title="Search all patches across banks">
              <span class="search-ico" aria-hidden="true">${sgIcon("search", 13)}</span>
              <span class="triton-search-trigger-label">Search patches…</span>
            </button>
            <button type="button" class="triton-import-btn" id="triton-import-user-btn" aria-label="Import user SF2 or WAV sound" title="Import user .sf2 SoundFont or .wav sample">+ IMPORT</button>
          </div>
        </div>

        <!-- TouchView Screen Body -->
        <div class="touchview-screen">
          ${this.renderTouchViewContent(programs)}
        </div>
      </div>
    `;

    this.bindSubTabs();
    this.bindBrowseModeToggle();
    this.bindBankButtons();
    this.bindProgramGrid();
    this.bindFastScroll();
    this.bindRealtimeKnobs();
    this.bindSearch();
    this.container?.querySelector("#triton-import-user-btn")?.addEventListener("click", () => {
      userSoundImportModal.open();
    });
    this.bindIfxMfxControls();
    this.bindEasyEditControls();
    this.bindArpControls();
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => this._syncSubTabSliders());
    } else {
      this._syncSubTabSliders();
    }
  }

  _syncSubTabSliders() {
    const subList = this.container?.querySelector(".nav-cluster-left");
    syncSlidingTabIndicator(subList, subList?.querySelector(".triton-subtab.active"));
    const modeList = this.container?.querySelector(".triton-browse-mode-toggle");
    syncSlidingTabIndicator(modeList, modeList?.querySelector(".triton-mode-btn.active"));
  }

  renderTouchViewContent(programs) {
    if (this.activeSubTab === "IFX/MFX") {
      return this.renderIfxMfxMatrix();
    }
    if (this.activeSubTab === "EASY") {
      return this.renderEasyEditView();
    }
    if (this.activeSubTab === "ARP") {
      return this.renderArpView();
    }

    const isFavMode = this.browseMode === "FAV";
    const isArrangingFav = isFavMode && this.favArrangeMode && programs.length > 1;
    if (isFavMode && programs.length <= 1 && this.favArrangeMode) {
      this.favArrangeMode = false;
    }
    const movedId = this._lastMovedFavId;
    this._lastMovedFavId = null;

    const favToolbarHtml =
      isFavMode && programs.length > 0
        ? `
      <div class="triton-fav-bar ${isArrangingFav ? "is-arranging" : ""}">
        <div class="triton-fav-bar-info">
          <span class="triton-fav-bar-icon">${sgIcon("spark", 12)}</span>
          <span class="triton-fav-bar-count">${programs.length} ${programs.length === 1 ? "Favorite" : "Favorites"}</span>
          <span class="triton-fav-bar-hint">${
            programs.length <= 1
              ? "Pin more patches to arrange your gig order"
              : isArrangingFav
                ? "Drag any patch or tap arrows to set your stage order"
                : "Drag to reorder or tap ARRANGE"
          }</span>
        </div>
        ${
          programs.length > 1
            ? `<button type="button" class="triton-fav-arrange-btn ${isArrangingFav ? "active" : ""}" id="triton-fav-arrange-btn" aria-pressed="${isArrangingFav ? "true" : "false"}" title="${isArrangingFav ? "Finish rearranging favorites" : "Rearrange favorite patches"}">
                ${sgIcon(isArrangingFav ? "check" : "sliders", 11)}
                <span>${isArrangingFav ? "DONE" : "ARRANGE"}</span>
              </button>`
            : ""
        }
      </div>
    `
        : "";

    const isMyUserBank = !isFavMode && this.browseMode === "BANKS" && this.activeBankId === "MY_USER";
    const myUserHintHtml = isMyUserBank
      ? `<div class="triton-my-user-hint" role="note">Hold any patch or tap the trash icon to delete · Imported SF2/WAV files appear here</div>`
      : "";

    return `
      <!-- Bank / Instrument Selectors Row (omitted in FAV mode for a single flat list) -->
      ${this.renderBanksOrInstrumentsRow()}
      ${favToolbarHtml}
      ${myUserHintHtml}

      <!-- TouchView Program Grid -->
      <div class="touchview-program-grid ${isFavMode ? "is-fav-grid" : ""} ${isArrangingFav ? "is-fav-arranging" : ""} ${isMyUserBank ? "is-my-user-grid" : ""}">
        ${
          programs.length === 0 && isFavMode
            ? `<div class="triton-fav-empty" style="grid-column:1/-1;padding:18px 12px;text-align:center;color:var(--text-muted,#94a3b8);font-size:0.74rem;font-weight:700;">No pinned favorites yet — tap the star on any patch in BANKS or INSTRUMENTS.</div>`
            : programs
                .map((p, idx) => {
                  const cellBankId = p._sourceBankId || this.activeBankId;
                  const isCombiCell = cellBankId === "COMBI";
                  const isUserDeletable =
                    typeof p.id === "string" &&
                    (p.id.startsWith("user_bank:") ||
                      p.id.startsWith("user_stage:") ||
                      p.id.startsWith("user_split:"));
                  const cellBadge = isCombiCell
                    ? `${sgIcon(this._getCombiIconName(p), 10)} COMBI`
                    : escapeHtml(p._sourceBankLabel || cellBankId.replace("_", " "));
                  const isFirst = idx === 0;
                  const isLast = idx === programs.length - 1;
                  const justMovedClass = movedId && movedId === p.id ? "fav-just-moved" : "";
                  const cellIcon = this._getPatchIconInfo(p);
                  const displayName = this._stripLeadingEmoji(p.name);
                  return `
          <button type="button" class="triton-prog-cell ${this.isGridCellActive(p) ? "active" : ""} ${justMovedClass}" data-prog-id="${escapeAttr(p.id)}" data-fav-index="${idx}" ${isUserDeletable ? 'data-user-deletable="1"' : ""} tabindex="${p.id === this.focusedProgramId ? "0" : "-1"}" aria-label="Program ${escapeAttr(p.num)}: ${escapeAttr(displayName)}" aria-pressed="${this.isGridCellActive(p) ? "true" : "false"}">
            ${isArrangingFav ? `<span class="fav-drag-grip" aria-hidden="true">${sgIcon("grip", 11)}</span>` : ""}
            ${isFavMode ? `<span class="fav-order-badge" aria-hidden="true">#${idx + 1}</span>` : ""}
            <span class="prog-bank-code">${cellBadge}</span>
            <span class="prog-num">${escapeHtml(p.num)}</span>
            <span class="prog-cat-icon" data-cat="${escapeAttr(cellIcon.tone)}" aria-hidden="true">${sgIcon(cellIcon.icon, 12)}</span>
            <span class="prog-name-label">${escapeHtml(displayName)}</span>
            ${
              isArrangingFav
                ? `<span class="fav-nudge-group" data-fav-id="${escapeAttr(p.id)}">
                    <span role="button" tabindex="0" class="fav-nudge-btn ${isFirst ? "is-disabled" : ""}" data-fav-move="-1" data-fav-id="${escapeAttr(p.id)}" aria-label="Move ${escapeAttr(p.name)} earlier" aria-disabled="${isFirst ? "true" : "false"}" title="Move earlier">${sgIcon("chevronLeft", 11)}</span>
                    <span role="button" tabindex="0" class="fav-nudge-btn ${isLast ? "is-disabled" : ""}" data-fav-move="1" data-fav-id="${escapeAttr(p.id)}" aria-label="Move ${escapeAttr(p.name)} later" aria-disabled="${isLast ? "true" : "false"}" title="Move later">${sgIcon("chevronRight", 11)}</span>
                  </span>`
                : ""
            }
            ${
              isMyUserBank && isUserDeletable
                ? `<span role="button" tabindex="0" class="prog-delete-btn" data-delete-prog-id="${escapeAttr(p.id)}" aria-label="Delete ${escapeAttr(displayName)}" title="Delete patch">${sgIcon("trash", 11)}</span>`
                : ""
            }
            <span class="prog-star ${this.favoriteIds?.has(p.id) ? "is-fav" : ""}" data-fav-id="${escapeAttr(p.id)}" title="Pin or unpin favorite patch">${sgIcon("spark", 10)}</span>
          </button>
        `;
                })
                .join("")
        }
      </div>
    `;
  }

  renderBanksOrInstrumentsRow() {
    if (this.browseMode === "FAV") {
      return "";
    }
    if (this.browseMode === "INSTRUMENTS") {
      const counts = new Map();
      for (const item of this._getAllCanonicalProgramsWithSource()) {
        counts.set(item._instrumentCat, (counts.get(item._instrumentCat) || 0) + 1);
      }
      return `
        <div class="triton-banks-row triton-instruments-row" role="tablist" aria-label="Instrument Categories">
          ${INSTRUMENT_CATEGORIES.map(cat => {
            const count = counts.get(cat.id) || 0;
            const active = this.activeInstrumentCat === cat.id;
            return `
              <button type="button" class="triton-bank-card triton-inst-card ${active ? "active" : ""}" data-inst-cat="${escapeAttr(cat.id)}" aria-pressed="${active ? "true" : "false"}" title="${escapeAttr(`${cat.label}: ${cat.shortDesc} (${count} patches)`)}">
                <div class="bank-thumb-preview">
                  ${sgIcon(cat.icon, 16, "bank-svg-icon")}
                </div>
                <div class="bank-meta">
                  <span class="bank-card-title">${escapeHtml(cat.label)}</span>
                  <span class="bank-card-desc">${count} patches</span>
                </div>
              </button>
            `;
          }).join("")}
        </div>
      `;
    }

    const BANK_ICONS = {
      USER_A: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-triton" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8v8M10 8v8M14 8v8M18 8v8"/><path d="M6 12h4M14 12h4"/></svg>`,
      MY_USER: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-combi" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>`,
      KORG_M1: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-m1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><path d="M7 15v-2M12 15v-3M17 15v-1"/></svg>`,
      Y_EOS: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-yeos" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
      EDM_CLUB: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-edm" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
      COMBI: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-combi" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
      PERCUSSION: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-drums" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>`,
      CINEMATIC_FX: `<svg viewBox="0 0 24 24" class="bank-svg-icon icon-cinema" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M4 11V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><path d="m4 11 16-4"/><path d="m9 5 2 6"/><path d="m14 5 2 6"/></svg>`,
    };

    const bankCardHtml = b => `
          <button type="button" class="triton-bank-card ${this.activeBankId === b.id ? "active" : ""}" data-bank="${escapeAttr(b.id)}" aria-pressed="${this.activeBankId === b.id ? "true" : "false"}">
            <div class="bank-thumb-preview">
              ${BANK_ICONS[b.id] || `<div class="mini-triton-icon"></div>`}
            </div>
            <div class="bank-meta">
              <span class="bank-card-title">${escapeHtml(b.name)}</span>
              <span class="bank-card-desc">${escapeHtml(b.category)}</span>
            </div>
          </button>
        `;

    const combiCardHtml = () => `
          <button type="button" class="triton-bank-card ${this.activeBankId === "COMBI" ? "active" : ""}" data-bank="COMBI" aria-pressed="${this.activeBankId === "COMBI" ? "true" : "false"}">
            <div class="bank-thumb-preview">
              ${BANK_ICONS.COMBI}
            </div>
            <div class="bank-meta">
              <span class="bank-card-title">COMBI</span>
              <span class="bank-card-desc">4-Timbre Stacks</span>
            </div>
          </button>
        `;

    const myUserCardHtml = () => {
      const count = this.getMyUserPrograms().length;
      return `
          <button type="button" class="triton-bank-card ${this.activeBankId === "MY_USER" ? "active" : ""}" data-bank="MY_USER" aria-pressed="${this.activeBankId === "MY_USER" ? "true" : "false"}">
            <div class="bank-thumb-preview">
              ${BANK_ICONS.MY_USER}
            </div>
            <div class="bank-meta">
              <span class="bank-card-title">MY USER</span>
              <span class="bank-card-desc">${count} Saved Creations</span>
            </div>
          </button>
        `;
    };

    const bankRowOrder = ["USER_A", "MY_USER", "KORG_M1", "Y_EOS", "EDM_CLUB", "COMBI", "PERCUSSION", "CINEMATIC_FX"];

    return `
      <div class="triton-banks-row">
        ${bankRowOrder
          .map(bankId => {
            if (bankId === "COMBI") return combiCardHtml();
            if (bankId === "MY_USER") return myUserCardHtml();
            const b = TRITON_BANKS[bankId];
            return b ? bankCardHtml(b) : "";
          })
          .join("")}
      </div>
    `;
  }

  renderIfxMfxMatrix() {
    const fx = audioCore.fxRack;
    const isCompressor = fx?.compressor?.enabled;
    const isBitcrusher = fx?.bitcrusher?.enabled;
    const isWidener = fx?.stereoWidener?.enabled;
    const isAutopan = fx?.autopan?.enabled;
    const isChorus = fx?.chorus?.enabled;
    const isTube = fx?.tube?.enabled;
    const isPhaser = fx?.phaser?.enabled;
    const isFlanger = fx?.flanger?.enabled;
    const isRotary = fx?.rotary?.enabled;
    const isTremolo = fx?.tremolo?.enabled;
    const isDelay = fx?.delay?.enabled;
    const isReverb = fx?.reverb?.enabled;

    const fmtParam = (param, val) => this.formatFxParamValue(param, val);
    const paramRow = (label, param, min, max, step, val) => `
                <div class="slot-param">
                  <span class="slot-param-label">${label}</span>
                  <input type="range" class="fx-slider" data-fx-param="${param}" min="${min}" max="${max}" step="${step}" value="${val}"/>
                  <span class="slot-param-val" data-fx-val="${param}">${fmtParam(param, val)}</span>
                </div>`;

    const cThresh = fx?.compressor?.threshold ?? -24;
    const cRatio = fx?.compressor?.ratio ?? 4;
    const cMakeup = fx?.compressor?.makeup ?? 3;
    const cMix = fx?.compressor?.mix ?? 0.85;
    const apRate = fx?.autopan?.rate ?? 2.1;
    const apDepth = fx?.autopan?.depth ?? 0.85;
    const apMix = fx?.autopan?.mix ?? 0.85;
    const chMix = fx?.chorus?.mix ?? 0.55;
    const chRate = fx?.chorus?.rate ?? 1.1;
    const tDrive = fx?.tube?.drive ?? 0.18;
    const tTone = fx?.tube?.tone ?? 12000;
    const phRate = fx?.phaser?.rate ?? 0.65;
    const phMix = fx?.phaser?.mix ?? 0.6;
    const rotMix = fx?.rotary?.mix ?? 0.65;
    const flRate = fx?.flanger?.rate ?? 0.45;
    const flMix = fx?.flanger?.mix ?? 0.45;
    const flFb = fx?.flanger?.feedback ?? 0.22;
    const trRate = fx?.tremolo?.rate ?? 4.5;
    const trDepth = fx?.tremolo?.depth ?? 0.55;
    const trMix = fx?.tremolo?.mix ?? 0.6;
    const crBits = fx?.bitcrusher?.bits ?? 8;
    const crDown = fx?.bitcrusher?.downsampleFreq ?? 8000;
    const crMix = fx?.bitcrusher?.mix ?? 0.65;
    const wiWidth = fx?.stereoWidener?.width ?? 1.4;
    const wiHaas = fx?.stereoWidener?.haasDelayMs ?? 18;
    const wiMix = fx?.stereoWidener?.mix ?? 0.7;
    const dlMix = fx?.delay?.mix ?? 0.25;
    const dlFb = fx?.delay?.feedback ?? 0.3;
    const dlDiv = fx?.delay?.division ?? 0.375;
    const rvMix = fx?.reverb?.mix ?? 0.25;
    const rvDecay = fx?.reverb?.decay ?? 2.2;
    const rvSize = fx?.reverb?.roomSize ?? 0.45;
    const eqLow = fx?.masterEq?.lowDb ?? fx?.masterEq?.lowShelf?.gain?.value ?? 0.0;
    const eqMid = fx?.masterEq?.midDb ?? fx?.masterEq?.midPeak?.gain?.value ?? 0.0;
    const eqHigh = fx?.masterEq?.highDb ?? fx?.masterEq?.highShelf?.gain?.value ?? 0.0;

    return `
      <div class="ifx-mfx-workspace">
        <div class="ifx-mfx-header">
          <span class="ifx-title">MULTI-EFFECTS ROUTING MATRIX</span>
          <span class="ifx-chip">IFX 1–10 · MFX 1–2 · MEQ</span>
        </div>

        <div class="ifx-mfx-grid">
          <!-- Insert Effects (IFX) -->
          <div class="ifx-column">
            <h4 class="ifx-col-title">INSERT EFFECTS (IFX)</h4>

            <div class="ifx-slot-card ${isCompressor ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 0</span>
                <span class="slot-name">001: Studio Dynamics Compressor</span>
                <button type="button" class="slot-toggle ${isCompressor ? "active" : ""}" data-fx="compressor">${isCompressor ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("THRESH", "comp-thresh", -60, 0, 1, cThresh)}
                ${paramRow("RATIO", "comp-ratio", 1, 20, 0.5, cRatio)}
                ${paramRow("MAKEUP", "comp-makeup", 0, 18, 0.5, cMakeup)}
                ${paramRow("MIX", "comp-mix", 0, 1, 0.05, cMix)}
              </div>
            </div>

            <div class="ifx-slot-card ${isAutopan ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 1</span>
                <span class="slot-name">034: Stereo Auto-Pan / Tremolo</span>
                <button type="button" class="slot-toggle ${isAutopan ? "active" : ""}" data-fx="autopan">${isAutopan ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("RATE", "autopan-rate", 0.2, 8.0, 0.1, apRate)}
                ${paramRow("DEPTH", "autopan-depth", 0, 1, 0.05, apDepth)}
                ${paramRow("MIX", "autopan-mix", 0, 1, 0.05, apMix)}
              </div>
            </div>

            <div class="ifx-slot-card ${isChorus ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 2</span>
                <span class="slot-name">018: Stereo Ensemble Chorus</span>
                <button type="button" class="slot-toggle ${isChorus ? "active" : ""}" data-fx="chorus">${isChorus ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("MIX", "chorus-mix", 0, 1, 0.05, chMix)}
                ${paramRow("RATE", "chorus-rate", 0.2, 6.0, 0.1, chRate)}
              </div>
            </div>

            <div class="ifx-slot-card ${isTube ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 3</span>
                <span class="slot-name">006: Valve Force Tube Drive</span>
                <button type="button" class="slot-toggle ${isTube ? "active" : ""}" data-fx="tube">${isTube ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("DRIVE", "tube-drive", 0, 1, 0.02, tDrive)}
                ${paramRow("TONE", "tube-tone", 2000, 16000, 500, tTone)}
              </div>
            </div>

            <div class="ifx-slot-card ${isPhaser ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 4</span>
                <span class="slot-name">024: Vintage Analog Phaser</span>
                <button type="button" class="slot-toggle ${isPhaser ? "active" : ""}" data-fx="phaser">${isPhaser ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("RATE", "phaser-rate", 0.1, 5.0, 0.1, phRate)}
                ${paramRow("MIX", "phaser-mix", 0, 1, 0.05, phMix)}
              </div>
            </div>

            <div class="ifx-slot-card ${isRotary ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 5</span>
                <span class="slot-name">042: Leslie 122 Rotary Cabinet</span>
                <button type="button" class="slot-toggle ${isRotary ? "active" : ""}" data-fx="rotary">${isRotary ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                <button type="button" class="rotary-speed-btn-triton" id="triton-rotary-speed">${fx?.rotary?.speedMode === "fast" ? "FAST (TREMOLO)" : "SLOW (CHORALE)"}</button>
                ${paramRow("MIX", "rotary-mix", 0, 1, 0.05, rotMix)}
              </div>
            </div>

            <div class="ifx-slot-card ${isFlanger ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 6</span>
                <span class="slot-name">022: Stereo Tape Flanger</span>
                <button type="button" class="slot-toggle ${isFlanger ? "active" : ""}" data-fx="flanger">${isFlanger ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("RATE", "flanger-rate", 0.1, 5.0, 0.1, flRate)}
                ${paramRow("MIX", "flanger-mix", 0, 1, 0.05, flMix)}
                ${paramRow("FEEDBACK", "flanger-feedback", 0, 0.5, 0.05, flFb)}
              </div>
            </div>

            <div class="ifx-slot-card ${isTremolo ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 7</span>
                <span class="slot-name">021: Vintage Optical Tremolo</span>
                <button type="button" class="slot-toggle ${isTremolo ? "active" : ""}" data-fx="tremolo">${isTremolo ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("RATE", "tremolo-rate", 0.2, 12.0, 0.1, trRate)}
                ${paramRow("DEPTH", "tremolo-depth", 0, 1, 0.05, trDepth)}
                ${paramRow("MIX", "tremolo-mix", 0, 1, 0.05, trMix)}
              </div>
            </div>

            <div class="ifx-slot-card ${isBitcrusher ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 8</span>
                <span class="slot-name">014: Retro Bitcrusher / Decimator</span>
                <button type="button" class="slot-toggle ${isBitcrusher ? "active" : ""}" data-fx="bitcrusher">${isBitcrusher ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("BITS", "crush-bits", 2, 16, 1, crBits)}
                ${paramRow("RATE", "crush-downsample", 1000, 20000, 500, crDown)}
                ${paramRow("MIX", "crush-mix", 0, 1, 0.05, crMix)}
              </div>
            </div>

            <div class="ifx-slot-card ${isWidener ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag">IFX 9</span>
                <span class="slot-name">038: Haas Stereo Spatial Widener</span>
                <button type="button" class="slot-toggle ${isWidener ? "active" : ""}" data-fx="stereo-widener">${isWidener ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("WIDTH", "widener-width", 0, 2.5, 0.1, wiWidth)}
                ${paramRow("HAAS", "widener-haas", 1, 35, 1, wiHaas)}
                ${paramRow("MIX", "widener-mix", 0, 1, 0.05, wiMix)}
              </div>
            </div>
          </div>

          <!-- Master Effects (MFX) & MEQ -->
          <div class="mfx-column">
            <h4 class="ifx-col-title">MASTER EFFECTS (MFX) &amp; EQ</h4>

            <div class="mfx-slot-card ${isDelay ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag mfx-tag">MFX 1</span>
                <span class="slot-name">051: Ping-Pong Tape Delay</span>
                <button type="button" class="slot-toggle ${isDelay ? "active" : ""}" data-fx="delay">${isDelay ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("RETURN", "delay-mix", 0, 1, 0.05, dlMix)}
                ${paramRow("FEEDBACK", "delay-feedback", 0, 0.7, 0.05, dlFb)}
                ${paramRow("DIVISION", "delay-division", 0.125, 1.0, 0.125, dlDiv)}
              </div>
            </div>

            <div class="mfx-slot-card ${isReverb ? "is-on" : ""}">
              <div class="slot-bar">
                <span class="slot-tag mfx-tag">MFX 2</span>
                <span class="slot-name">089: Concert Hall / Plate Reverb</span>
                <button type="button" class="slot-toggle ${isReverb ? "active" : ""}" data-fx="reverb">${isReverb ? "ON" : "OFF"}</button>
              </div>
              <div class="slot-knobs">
                ${paramRow("RETURN", "reverb-mix", 0, 1, 0.05, rvMix)}
                ${paramRow("DECAY", "reverb-decay", 0.5, 5.0, 0.1, rvDecay)}
                ${paramRow("SIZE", "reverb-size", 0.05, 1.0, 0.05, rvSize)}
              </div>
            </div>

            <div class="meq-slot-card">
              <div class="slot-bar">
                <span class="slot-tag meq-tag">MEQ</span>
                <span class="slot-name">Master 3-Band Equalizer</span>
              </div>
              <div class="meq-controls">
                <div class="meq-band">
                  <span class="meq-band-label">LOW · 80Hz</span>
                  <input type="range" class="fx-slider" data-fx-param="eq-low" min="-12" max="12" step="0.5" value="${eqLow}"/>
                  <span class="slot-param-val" data-fx-val="eq-low">${fmtParam("eq-low", eqLow)}</span>
                </div>
                <div class="meq-band">
                  <span class="meq-band-label">MID · 1.4kHz</span>
                  <input type="range" class="fx-slider" data-fx-param="eq-mid" min="-12" max="12" step="0.5" value="${eqMid}"/>
                  <span class="slot-param-val" data-fx-val="eq-mid">${fmtParam("eq-mid", eqMid)}</span>
                </div>
                <div class="meq-band">
                  <span class="meq-band-label">HIGH · 10kHz</span>
                  <input type="range" class="fx-slider" data-fx-param="eq-high" min="-12" max="12" step="0.5" value="${eqHigh}"/>
                  <span class="slot-param-val" data-fx-val="eq-high">${fmtParam("eq-high", eqHigh)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  formatFxParamValue(param, rawVal) {
    const v = Number(rawVal);
    if (!Number.isFinite(v)) return "--";
    switch (param) {
      case "comp-thresh":
        return `${Math.round(v)}dB`;
      case "comp-ratio":
        return `${v.toFixed(1)}:1`;
      case "comp-makeup":
      case "eq-low":
      case "eq-mid":
      case "eq-high":
        return `${v > 0 ? "+" : ""}${v.toFixed(1)}dB`;
      case "autopan-rate":
      case "chorus-rate":
      case "phaser-rate":
      case "flanger-rate":
      case "tremolo-rate":
        return `${v.toFixed(1)}Hz`;
      case "tube-tone":
      case "crush-downsample":
        return v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}Hz`;
      case "crush-bits":
        return `${Math.round(v)}bit`;
      case "widener-width":
        return `${v.toFixed(1)}x`;
      case "widener-haas":
        return `${Math.round(v)}ms`;
      case "reverb-decay":
        return `${v.toFixed(1)}s`;
      case "delay-division":
        return `${v.toFixed(3)}`;
      default:
        return `${Math.round(v * 100)}%`;
    }
  }

  renderEasyEditView() {
    const cutoff = this.activeProg?.cutoff ?? 6000;
    const reso = this.activeProg?.Q ?? 1.2;
    const attack = this.activeProg?.attack ?? 0.002;
    const decay = this.activeProg?.decay ?? 0.65;
    const sustain = this.activeProg?.sustain ?? 0.72;
    const release = this.activeProg?.release ?? 0.35;
    const isLight =
      typeof document !== "undefined" &&
      document.documentElement?.getAttribute("data-theme") === "light";
    const fmtFreq = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
    const fmtTime = (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
    const fmtPct = (v) => `${Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 100)}%`;

    return `
      <div class="easy-edit-workspace">
        <div class="ifx-mfx-header">
          <span class="ifx-title">EASY EDIT · ${escapeHtml(String(this.activeProg?.name || "PROGRAM").toUpperCase())}</span>
          <span class="ifx-chip">LIVE MACRO TONE</span>
        </div>

        <div class="easy-groups-grid">
          <section class="easy-group-card">
            <div class="easy-group-head">
              <span class="slot-tag">FILTER</span>
              <span class="easy-group-title">Low-Pass Tone Shaper</span>
            </div>
            <div class="easy-sliders-stack">
              <div class="easy-slider-card">
                <div class="easy-slider-head">
                  <label for="easy-cutoff-slider">CUTOFF</label>
                  <span class="easy-slider-val" id="easy-cutoff-val">${fmtFreq(cutoff)}</span>
                  <button type="button" class="easy-reset-btn" data-easy-reset="cutoff" title="Reset Cutoff to 6.0 kHz">RST</button>
                </div>
                <input type="range" class="fx-slider easy-range" min="500" max="12000" step="50" value="${cutoff}" id="easy-cutoff-slider"/>
              </div>
              <div class="easy-slider-card">
                <div class="easy-slider-head">
                  <label for="easy-reso-slider">RESONANCE</label>
                  <span class="easy-slider-val" id="easy-reso-val">Q ${Number(reso).toFixed(1)}</span>
                  <button type="button" class="easy-reset-btn" data-easy-reset="reso" title="Reset Resonance to Q 1.2">RST</button>
                </div>
                <input type="range" class="fx-slider easy-range" min="0.5" max="8" step="0.1" value="${reso}" id="easy-reso-slider"/>
              </div>
            </div>
          </section>

          <section class="easy-group-card">
            <div class="easy-group-head">
              <span class="slot-tag mfx-tag">AMP EG</span>
              <span class="easy-group-title">Envelope Response (ADSR)</span>
            </div>
            <div class="fx-graph-box easy-adsr-graph-box">
              <svg id="easy-adsr-svg" viewBox="0 0 240 58" width="100%" height="58" aria-label="ADSR envelope curve">${renderAdsrCurveSvg({ attack, decay, sustain, release, isLight })}</svg>
            </div>
            <div class="easy-sliders-stack">
              <div class="easy-slider-card">
                <div class="easy-slider-head">
                  <label for="easy-attack-slider">ATTACK</label>
                  <span class="easy-slider-val" id="easy-attack-val">${fmtTime(attack)}</span>
                  <button type="button" class="easy-reset-btn" data-easy-reset="attack" title="Reset Attack to 2 ms">RST</button>
                </div>
                <input type="range" class="fx-slider easy-range" min="0.001" max="1.5" step="0.01" value="${attack}" id="easy-attack-slider"/>
              </div>
              <div class="easy-slider-card">
                <div class="easy-slider-head">
                  <label for="easy-decay-slider">DECAY</label>
                  <span class="easy-slider-val" id="easy-decay-val">${fmtTime(decay)}</span>
                  <button type="button" class="easy-reset-btn" data-easy-reset="decay" title="Reset Decay to 650 ms">RST</button>
                </div>
                <input type="range" class="fx-slider easy-range" min="0.05" max="4.0" step="0.05" value="${decay}" id="easy-decay-slider"/>
              </div>
              <div class="easy-slider-card">
                <div class="easy-slider-head">
                  <label for="easy-sustain-slider">SUSTAIN</label>
                  <span class="easy-slider-val" id="easy-sustain-val">${fmtPct(sustain)}</span>
                  <button type="button" class="easy-reset-btn" data-easy-reset="sustain" title="Reset Sustain to 72%">RST</button>
                </div>
                <input type="range" class="fx-slider easy-range" min="0" max="1" step="0.01" value="${sustain}" id="easy-sustain-slider"/>
              </div>
              <div class="easy-slider-card">
                <div class="easy-slider-head">
                  <label for="easy-release-slider">RELEASE</label>
                  <span class="easy-slider-val" id="easy-release-val">${fmtTime(release)}</span>
                  <button type="button" class="easy-reset-btn" data-easy-reset="release" title="Reset Release to 350 ms">RST</button>
                </div>
                <input type="range" class="fx-slider easy-range" min="0.05" max="3.0" step="0.05" value="${release}" id="easy-release-slider"/>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;
  }

  renderArpView() {
    const patKeyToLabel = {
      up: "UP",
      down: "DOWN",
      up_down: "UP/DOWN",
      random: "RANDOM",
      chord_strum: "CHORD STRUM",
      gospel_roll: "GOSPEL ROLL",
    };
    const rateKeyToLabel = {
      "1/16": "1/16 (Default)",
      "1/8": "1/8",
      "1/8T": "1/8T",
      "1/4": "1/4",
    };
    const curPat = patKeyToLabel[arpeggiator.pattern] || this.activeProg?.arpPattern || multiLayerEngine.arpPattern || "UP";
    const curRes = rateKeyToLabel[arpeggiator.rate] || this.activeProg?.arpResolution || multiLayerEngine.arpResolution || "1/16 (Default)";
    return `
      <div class="easy-edit-workspace">
        <div class="ifx-mfx-header">
          <span class="ifx-title">DUAL POLYPHONIC ARPEGGIATOR</span>
          <span class="ifx-chip">TEMPO SYNC</span>
        </div>

        <div class="arp-setup-box">
          <p class="arp-lead">Pattern generator mapped directly to your currently held chord notes and active tempo clock.</p>
          <div class="arp-step-rail" id="arp-step-rail" aria-label="Live arpeggiator step">
            ${Array.from({ length: 16 }, (_, i) => `<span class="arp-step" data-step="${i}" aria-hidden="true"></span>`).join("")}
          </div>
          <div class="easy-sliders-grid">
            <div class="easy-slider-card">
              <div class="easy-slider-head">
                <label for="arp-pat-sel">ARP PATTERN</label>
                <span class="easy-slider-val" id="arp-pat-val">${escapeHtml(curPat)}</span>
              </div>
              <select id="arp-pat-sel" class="workstation-select">
                <option value="UP" ${curPat === "UP" ? "selected" : ""}>UP</option>
                <option value="DOWN" ${curPat === "DOWN" ? "selected" : ""}>DOWN</option>
                <option value="UP/DOWN" ${curPat === "UP/DOWN" ? "selected" : ""}>UP/DOWN</option>
                <option value="RANDOM" ${curPat === "RANDOM" ? "selected" : ""}>RANDOM</option>
                <option value="CHORD STRUM" ${curPat === "CHORD STRUM" ? "selected" : ""}>CHORD STRUM</option>
                <option value="GOSPEL ROLL" ${curPat === "GOSPEL ROLL" ? "selected" : ""}>GOSPEL ROLL</option>
              </select>
            </div>
            <div class="easy-slider-card">
              <div class="easy-slider-head">
                <label for="arp-res-sel">RESOLUTION</label>
                <span class="easy-slider-val" id="arp-res-val">${escapeHtml(curRes.split(" ")[0])}</span>
              </div>
              <select id="arp-res-sel" class="workstation-select">
                <option value="1/16 (Default)" ${curRes.startsWith("1/16") ? "selected" : ""}>1/16 (Default)</option>
                <option value="1/8" ${curRes === "1/8" ? "selected" : ""}>1/8</option>
                <option value="1/8T" ${curRes === "1/8T" ? "selected" : ""}>1/8T</option>
                <option value="1/4" ${curRes === "1/4" ? "selected" : ""}>1/4</option>
              </select>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  bindSubTabs() {
    this.container.querySelectorAll(".triton-subtab").forEach(btn => {
      let lastTap = 0;
      const handleTab = (e) => {
        if (e) {
          e.preventDefault();
          e.stopPropagation();
        }
        const now = performance.now();
        if (now - lastTap < 120) return;
        lastTap = now;
        const prevTab = this.activeSubTab;
        const nextTab = btn.getAttribute("data-tab");
        if (nextTab === prevTab) return;
        const SUBTAB_ORDER = { BROWSER: 0, EASY: 1, "IFX/MFX": 2, ARP: 3 };
        const dir =
          (SUBTAB_ORDER[nextTab] ?? 0) >= (SUBTAB_ORDER[prevTab] ?? 0) ? 1 : -1;
        try { multiLayerEngine.allNotesOff(); } catch (err) {}
        this.activeSubTab = nextTab;
        try {
          localStorage.setItem(TRITON_SUBTAB_KEY, nextTab);
        } catch (_e) {}
        // Don't full render - just update sub-tab buttons and content area
        this.container.querySelectorAll(".triton-subtab").forEach(b => {
          b.classList.toggle("active", b.getAttribute("data-tab") === this.activeSubTab);
        });
        this._syncSubTabSliders();
        const screen = this.container.querySelector(".touchview-screen");
        if (screen) {
          const programs = this.getGridPrograms();
          screen.innerHTML = this.renderTouchViewContent(programs);
          this.bindBankButtons();
          this.bindProgramGrid();
          this.bindFastScroll();
          this.bindIfxMfxControls();
          this.bindEasyEditControls();
          this.bindArpControls();
          animateTritonSubTab(screen, this.activeSubTab, dir);
        }
      };
      btn.addEventListener("touchstart", (e) => {
        e.stopPropagation();
      }, { passive: true });
      btn.addEventListener("touchend", (e) => {
        e.stopPropagation();
      }, { passive: true });
      btn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
      });
      btn.addEventListener("click", handleTab);
    });
  }

  bindBrowseModeToggle() {
    this.container?.querySelectorAll(".triton-mode-btn").forEach(btn => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const nextMode = btn.getAttribute("data-browse-mode");
        if (nextMode !== "BANKS" && nextMode !== "INSTRUMENTS" && nextMode !== "FAV") return;
        const prevMode = this.browseMode;
        const MODE_ORDER = { BANKS: 0, INSTRUMENTS: 1, FAV: 2 };
        const dir =
          (MODE_ORDER[nextMode] ?? 0) >= (MODE_ORDER[prevMode] ?? 0) ? 1 : -1;
        const modeChanged = prevMode !== nextMode;
        this.browseMode = nextMode;
        if (nextMode !== "FAV") {
          this.favArrangeMode = false;
        }
        try {
          localStorage.setItem("soundgig_triton_browse_mode", this.browseMode);
        } catch (_e) {}

        this.container.querySelectorAll(".triton-mode-btn").forEach(b => {
          const active = b.getAttribute("data-browse-mode") === this.browseMode;
          b.classList.toggle("active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
        if (nextMode === "FAV") {
          animateFavPop(btn.querySelector?.("svg"), true);
          if (!this._userStagePatchesLoaded) {
            this._refreshMyUserBank(true);
          }
        } else {
          animateTabIconPop(btn);
        }
        this._syncSubTabSliders();

        const animateBrowseModeScreen = (screenEl) => {
          if (!screenEl) return;
          const grid = screenEl.querySelector?.(".touchview-program-grid");
          if (this.browseMode === "FAV") {
            animateLcdSwap(screenEl.querySelector?.(".triton-fav-bar"));
            animateGridDirectionalSweep(grid, dir, ".triton-prog-cell", 24);
          } else {
            animateRibbonFan(screenEl, dir, ".triton-bank-card", 12);
            animateGridDirectionalSweep(grid, dir, ".triton-prog-cell", 24);
          }
        };

        if (this.activeSubTab !== "BROWSER") {
          this.activeSubTab = "BROWSER";
          this.container.querySelectorAll(".triton-subtab").forEach(b => {
            b.classList.toggle("active", b.getAttribute("data-tab") === "BROWSER");
          });
          const screen = this.container.querySelector(".touchview-screen");
          if (screen) {
            screen.innerHTML = this.renderTouchViewContent(this.getGridPrograms());
            this.bindBankButtons();
            this.bindProgramGrid();
            this.bindFastScroll();
            animateBrowseModeScreen(screen);
          }
          return;
        }

        if (!modeChanged) return;
        const screen = this.container.querySelector(".touchview-screen");
        if (screen) {
          screen.innerHTML = this.renderTouchViewContent(this.getGridPrograms());
          this.bindBankButtons();
          this.bindProgramGrid();
          this.bindFastScroll();
          animateBrowseModeScreen(screen);
        }
      });
    });
  }

  bindBankButtons() {
    this.container.querySelectorAll(".triton-bank-card").forEach(btn => {
      let lastTap = 0;
      const handleBank = (e) => {
        if (e) {
          e.preventDefault();
          e.stopPropagation();
        }
        const now = performance.now();
        if (now - lastTap < 100) return;
        lastTap = now;
        const instCat = btn.getAttribute("data-inst-cat");
        if (instCat) {
          if (this.activeInstrumentCat !== instCat && isValidInstrumentCategory(instCat)) {
            const instCards = Array.from(
              this.container.querySelectorAll(".triton-inst-card[data-inst-cat]"),
            );
            const prevIdx = instCards.findIndex(
              (b) => b.getAttribute("data-inst-cat") === this.activeInstrumentCat,
            );
            const nextIdx = instCards.findIndex(
              (b) => b.getAttribute("data-inst-cat") === instCat,
            );
            const dir = nextIdx >= prevIdx ? 1 : -1;
            this.activeInstrumentCat = instCat;
            try {
              localStorage.setItem(
                "soundgig_triton_active_instrument_cat",
                this.activeInstrumentCat
              );
            } catch (_e) {}
            instCards.forEach(b => {
              const active = b.getAttribute("data-inst-cat") === this.activeInstrumentCat;
              b.classList.toggle("active", active);
              b.setAttribute("aria-pressed", active ? "true" : "false");
            });
            animateTabIconPop(btn);
            this._syncProgramGrid(this.getGridPrograms());
            animateGridDirectionalSweep(
              this.container?.querySelector?.(".touchview-program-grid"),
              dir,
              ".triton-prog-cell",
              24,
            );
          }
          return;
        }
        const newBank = btn.getAttribute("data-bank");
        if (newBank && this.activeBankId !== newBank) {
          const prevBank = this.activeBankId;
          const bankCards = Array.from(
            this.container.querySelectorAll(".triton-bank-card[data-bank]"),
          );
          const prevIdx = bankCards.findIndex(
            (b) => b.getAttribute("data-bank") === prevBank,
          );
          const nextIdx = bankCards.findIndex(
            (b) => b.getAttribute("data-bank") === newBank,
          );
          const dir = nextIdx >= prevIdx ? 1 : -1;
          this.activeBankId = newBank;
          // Decouple bank browsing from preset recall:
          // Selecting a bank tab only displays that bank's programs in the TouchView grid.
          // It does NOT recall or load the first preset, and plays NO sound.
          // The currently playing sound continues playing undisturbed until the user explicitly taps a program in the grid!
          try {
            localStorage.setItem("soundgig_triton_active_bank", this.activeBankId);
          } catch (_e) {}
          // Don't full render - just update bank cards and program grid
          bankCards.forEach(b => {
            const active = b.getAttribute("data-bank") === this.activeBankId;
            b.classList.toggle("active", active);
            b.setAttribute("aria-pressed", active ? "true" : "false");
          });
          animateTabIconPop(btn);
          // Switching to/from MY_USER needs the hint bar, delete buttons, and MY USER grid class.
          if (newBank === "MY_USER" || prevBank === "MY_USER") {
            this._refreshTouchViewGrid();
          } else {
            this._syncProgramGrid(this.getGridPrograms());
          }
          animateGridDirectionalSweep(
            this.container?.querySelector?.(".touchview-program-grid"),
            dir,
            ".triton-prog-cell",
            24,
          );
        }
      };
      btn.addEventListener("touchstart", (e) => {
        e.stopPropagation();
      }, { passive: true });
      btn.addEventListener("touchend", (e) => {
        e.stopPropagation();
      }, { passive: true });
      btn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
      });
      btn.addEventListener("click", handleBank);
    });
  }

  _createProgramCell(p, fallbackBankId) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = `triton-prog-cell${this.isGridCellActive(p) ? " active" : ""}`;
    cell.dataset.progId = p.id;
    cell.setAttribute("tabindex", p.id === this.focusedProgramId ? "0" : "-1");
    cell.setAttribute("aria-label", `Program ${p.num}: ${p.name}`);
    cell.setAttribute("aria-pressed", this.isGridCellActive(p) ? "true" : "false");

    const cellBankId = p._sourceBankId || fallbackBankId || "USER_A";
    const isCombiCell = cellBankId === "COMBI";
    const bankCode = p._sourceBankLabel || cellBankId.replace("_", " ");
    const codeKey = isCombiCell ? `__COMBI__:${this._getCombiIconName(p)}` : bankCode;

    const codeEl = document.createElement("span");
    codeEl.className = "prog-bank-code";
    if (isCombiCell) {
      codeEl.innerHTML = `${sgIcon(this._getCombiIconName(p), 10)} COMBI`;
    } else {
      codeEl.textContent = bankCode;
    }

    const numEl = document.createElement("span");
    numEl.className = "prog-num";
    numEl.textContent = p.num ?? "";

    const iconInfo = this._getPatchIconInfo(p);
    const displayName = this._stripLeadingEmoji(p.name);
    const iconEl = document.createElement("span");
    iconEl.className = "prog-cat-icon";
    iconEl.setAttribute("data-cat", iconInfo.tone);
    iconEl.setAttribute("aria-hidden", "true");
    iconEl.innerHTML = sgIcon(iconInfo.icon, 12);

    const nameEl = document.createElement("span");
    nameEl.className = "prog-name-label";
    nameEl.textContent = displayName;

    const starEl = document.createElement("span");
    starEl.className = "prog-star";
    starEl.innerHTML = sgIcon("spark", 10);

    cell.append(codeEl, numEl, iconEl, nameEl, starEl);
    cell._parts = { codeEl, numEl, iconEl, nameEl, codeKey, iconKey: `${iconInfo.tone}:${iconInfo.icon}` };
    return cell;
  }

  _stripLeadingEmoji(name) {
    const raw = String(name ?? "");
    const stripped = raw.replace(
      /^(?:\p{Extended_Pictographic})(?:\uFE0F|\u200D\p{Extended_Pictographic})*\s*/u,
      "",
    );
    return stripped || raw;
  }

  _getPatchIconInfo(prog) {
    const cat = String(prog?.category || "").toLowerCase();
    const name = String(prog?.name || "").toLowerCase();
    const text = `${cat} ${name}`;
    if (cat.includes("drum") || cat.includes("perc") || text.includes("kit") || text.includes("steelpan") || text.includes("conga") || text.includes("timbale")) {
      return { icon: "drum", tone: "drum" };
    }
    if (cat.includes("sfx") || cat.includes("fx") || text.includes("impact") || text.includes("riser") || text.includes("hit") || text.includes("downlifter")) {
      return { icon: "zap", tone: "fx" };
    }
    if (cat.includes("bell") || cat.includes("mallet") || text.includes("bell") || text.includes("chime") || text.includes("vibe") || text.includes("marimba") || text.includes("kalimba") || text.includes("celesta")) {
      return { icon: "bell", tone: "bell" };
    }
    if (cat.includes("vocal") || cat.includes("choir") || text.includes("vox") || text.includes("talkbox") || text.includes("choir") || text.includes("throat")) {
      return { icon: "mic", tone: "vocal" };
    }
    if (cat.includes("woodwind") || cat.includes("brass") || text.includes("sax") || text.includes("flute") || text.includes("clarinet") || text.includes("trumpet") || text.includes("trombone") || text.includes("brass") || text.includes("horn") || text.includes("harmonica")) {
      return { icon: "wind", tone: "wind" };
    }
    if (cat.includes("piano") || cat.includes("electric piano") || cat.includes("organ") || cat.includes("keyboard") || text.includes("piano") || text.includes("rhodes") || text.includes("roads") || text.includes("tine") || text.includes("organ") || text.includes("clav") || text.includes("wurli") || text.includes("keys")) {
      return { icon: "piano", tone: "keys" };
    }
    if (cat.includes("pad") || cat.includes("string") || cat.includes("orchestral") || text.includes("pad") || text.includes("string") || text.includes("violin") || text.includes("cello") || text.includes("ambient") || text.includes("sweep")) {
      return { icon: "layers", tone: "pad" };
    }
    if (cat.includes("lead") || cat.includes("synth") || cat.includes("bass") || text.includes("lead") || text.includes("synth") || text.includes("saw") || text.includes("trance") || text.includes("techno") || text.includes("bass")) {
      return { icon: "synth", tone: "synth" };
    }
    if (cat.includes("guitar") || text.includes("guitar") || text.includes("koto") || text.includes("harp") || text.includes("pluck")) {
      return { icon: "music", tone: "guitar" };
    }
    if (cat.includes("combi")) {
      return { icon: this._getCombiIconName(prog), tone: "combi" };
    }
    return { icon: "music", tone: "default" };
  }

  _getPatchIconName(prog) {
    return this._getPatchIconInfo(prog).icon;
  }

  _getCombiIconName(prog) {
    const text = `${prog?.category || ""} ${prog?.name || ""}`.toLowerCase();
    if (text.includes("drum") || text.includes("perc") || text.includes("conga")) return "drum";
    if (text.includes("worship") || text.includes("ambient") || text.includes("celestial") || text.includes("shimmer") || text.includes("cloud")) return "spark";
    if (text.includes("guitar") || text.includes("rock") || text.includes("blues") || text.includes("bossa")) return "guitar";
    if (text.includes("talkbox") || text.includes("vocal") || text.includes("choir")) return "mic";
    if (text.includes("synth") || text.includes("edm") || text.includes("cyber") || text.includes("wave") || text.includes("juno")) return "synth";
    if (text.includes("piano") || text.includes("ballad") || text.includes("rhodes") || text.includes("ep") || text.includes("dx7")) return "piano";
    return "layers";
  }

  _setProgramGridFocus(grid, cell, shouldFocus = false) {
    if (!grid || !cell || !grid.contains(cell)) return;

    this.focusedProgramId = cell.getAttribute("data-prog-id");
    grid.querySelectorAll(".triton-prog-cell").forEach(candidate => {
      candidate.setAttribute("tabindex", candidate === cell ? "0" : "-1");
    });
    if (shouldFocus) cell.focus();
  }

  _getProgramGridColumnCount(grid) {
    const template =
      typeof window !== "undefined"
        ? window.getComputedStyle?.(grid)?.gridTemplateColumns
        : "";
    return template ? template.trim().split(/\s+/).length : 4;
  }

  /**
   * Keyed DOM reconciliation for the TouchView program grid.
   * Reuses existing cell elements by `prog.id` and only patches changed text/active state,
   * eliminating full `grid.innerHTML` rebuilds and listener churn on search/bank switches.
   */
  _syncProgramGrid(programs) {
    const grid = this.container?.querySelector(".touchview-program-grid");
    if (!grid) return;
    grid.classList?.toggle?.(
      "is-my-user-grid",
      this.browseMode === "BANKS" && this.activeBankId === "MY_USER",
    );

    const focusedProgram = programs.find(
      p => p.id === this.focusedProgramId,
    );
    const activeProgram = programs.find(p => p.id === this.activeProg?.id);
    const focusId =
      focusedProgram?.id ?? activeProgram?.id ?? programs[0]?.id ?? null;
    this.focusedProgramId = focusId;

    if (!this._gridCellCache) {
      this._gridCellCache = new Map();
    }
    // Seed cache from initial server/template-rendered cells if present
    for (const existing of grid.querySelectorAll(".triton-prog-cell")) {
      const id = existing.getAttribute("data-prog-id");
      if (id && !this._gridCellCache.has(id)) {
        existing._parts = {
          codeEl: existing.querySelector(".prog-bank-code"),
          numEl: existing.querySelector(".prog-num"),
          iconEl: existing.querySelector(".prog-cat-icon"),
          nameEl: existing.querySelector(".prog-name-label"),
        };
        this._gridCellCache.set(id, existing);
      }
    }

    const fallbackBankId = this.activeBankId || "USER_A";
    const desired = [];
    for (const p of programs) {
      let cell = this._gridCellCache.get(p.id);
      const cellBankId = p._sourceBankId || fallbackBankId;
      const isCombiCell = cellBankId === "COMBI";
      const bankCode = p._sourceBankLabel || cellBankId.replace("_", " ");
      const codeKey = isCombiCell ? `__COMBI__:${this._getCombiIconName(p)}` : bankCode;
      if (!cell) {
        cell = this._createProgramCell(p, fallbackBankId);
        this._gridCellCache.set(p.id, cell);
      } else {
        const isActive = this.isGridCellActive(p);
        const displayName = this._stripLeadingEmoji(p.name);
        cell.classList.toggle("active", isActive);
        cell.setAttribute("aria-label", `Program ${p.num}: ${displayName}`);
        cell.setAttribute("aria-pressed", isActive ? "true" : "false");
        if (cell._parts?.codeEl && cell._parts.codeKey !== codeKey) {
          cell._parts.codeKey = codeKey;
          if (isCombiCell) {
            cell._parts.codeEl.innerHTML = `${sgIcon(this._getCombiIconName(p), 10)} COMBI`;
          } else {
            cell._parts.codeEl.textContent = bankCode;
          }
        }
        const numText = String(p.num ?? "");
        if (cell._parts?.numEl && cell._parts.numEl.textContent !== numText) {
          cell._parts.numEl.textContent = numText;
        }
        const nameText = this._stripLeadingEmoji(p.name);
        if (cell._parts?.nameEl && cell._parts.nameEl.textContent !== nameText) {
          cell._parts.nameEl.textContent = nameText;
        }
        const iconInfo = this._getPatchIconInfo(p);
        const iconKey = `${iconInfo.tone}:${iconInfo.icon}`;
        if (cell._parts?.iconEl && cell._parts.iconKey !== iconKey) {
          cell._parts.iconKey = iconKey;
          cell._parts.iconEl.setAttribute("data-cat", iconInfo.tone);
          cell._parts.iconEl.innerHTML = sgIcon(iconInfo.icon, 12);
        }
      }
      cell.setAttribute("tabindex", p.id === focusId ? "0" : "-1");
      desired.push(cell);
    }

    // Reconcile children in place: only move/insert/remove nodes that actually differ.
    const desiredSet = new Set(desired);
    for (let i = grid.children.length - 1; i >= 0; i--) {
      const child = grid.children[i];
      if (!desiredSet.has(child)) {
        child.remove();
      }
    }
    for (let i = 0; i < desired.length; i++) {
      const target = desired[i];
      const current = grid.children[i];
      if (current !== target) {
        grid.insertBefore(target, current || null);
      }
    }
  }

  _refreshTouchViewGrid() {
    const screen = this.container?.querySelector(".touchview-screen");
    if (!screen) return;
    const prevBanksScrollLeft =
      screen.querySelector(".triton-banks-row")?.scrollLeft ?? 0;
    this._gridCellCache = null;
    screen.innerHTML = this.renderTouchViewContent(this.getGridPrograms());
    const nextBanksRow = screen.querySelector(".triton-banks-row");
    if (nextBanksRow && prevBanksScrollLeft > 0) {
      nextBanksRow.scrollLeft = prevBanksScrollLeft;
    }
    this.bindBankButtons();
    this.bindProgramGrid();
    this.bindFastScroll();
    animateGridRipple(screen, ".triton-prog-cell", 24);
  }

  _bindFavPointerDrag(grid) {
    if (!grid?.classList?.contains("is-fav-grid")) return;
    const DRAG_THRESHOLD_PX = 8;
    const TOUCH_SCROLL_CANCEL_PX = 10;
    const TOUCH_LONG_PRESS_MS = 350;

    grid.addEventListener("contextmenu", (e) => {
      if (this.browseMode === "FAV" && e.target.closest?.(".triton-prog-cell")) {
        e.preventDefault();
      }
    });

    const createGhostForCell = (sourceCell, sourceId, rect, clientX, clientY, offsetX, offsetY) => {
      const ghost = document.createElement("div");
      ghost.className = "triton-fav-drag-ghost";
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      const nameText =
        sourceCell.querySelector(".prog-name-label")?.textContent || sourceId;
      const badgeText =
        sourceCell.querySelector(".fav-order-badge")?.textContent || "";
      const numSpan = document.createElement("span");
      numSpan.className = "fav-ghost-badge";
      numSpan.textContent = badgeText;
      const titleSpan = document.createElement("span");
      titleSpan.className = "fav-ghost-title";
      titleSpan.textContent = nameText;
      ghost.append(numSpan, titleSpan);
      document.body.appendChild(ghost);
      ghost.style.transform = `translate3d(${Math.round(clientX - offsetX)}px, ${Math.round(clientY - offsetY)}px, 0) scale(1.04)`;
      animateDragLift(ghost);
      return ghost;
    };

    const updateDropTarget = (sourceCell, currentTargetCell, clientX, clientY) => {
      const gridRect = grid.getBoundingClientRect();
      if (clientY < gridRect.top + 44) {
        grid.scrollTop -= 10;
      } else if (clientY > gridRect.bottom - 44) {
        grid.scrollTop += 10;
      }
      const under = document.elementFromPoint(clientX, clientY);
      const overCell = under?.closest?.(".triton-prog-cell");
      const validTarget =
        overCell && grid.contains(overCell) && overCell !== sourceCell ? overCell : null;
      if (currentTargetCell !== validTarget) {
        if (currentTargetCell) currentTargetCell.classList.remove("is-drop-target");
        if (validTarget) validTarget.classList.add("is-drop-target");
      }
      return validTarget;
    };

    // Dedicated Android/touch long-press drag path using touch events so
    // calling preventDefault() in non-passive touchmove cleanly locks scrolling
    // only after the 350ms hold triggers (and never fights normal swipe scrolling).
    grid.addEventListener(
      "touchstart",
      (e) => {
        if (this.browseMode !== "FAV" || this.favArrangeMode) return;
        if (e.touches.length !== 1) return;
        if (e.target.closest?.(".prog-star, .fav-nudge-btn, .prog-delete-btn")) return;

        const sourceCell = e.target.closest?.(".triton-prog-cell");
        if (!sourceCell || !grid.contains(sourceCell)) return;
        const sourceId = sourceCell.getAttribute("data-prog-id");
        if (!sourceId || this.getOrderedFavoriteIds().length < 2) return;

        const touch = e.changedTouches?.[0] || e.touches[0];
        if (!touch) return;
        const touchId = touch.identifier;
        const startX = touch.clientX;
        const startY = touch.clientY;
        const rect = sourceCell.getBoundingClientRect();
        const offsetX = startX - rect.left;
        const offsetY = startY - rect.top;

        let dragging = false;
        let holdTimer = null;
        let ghost = null;
        let currentTargetCell = null;

        const findTouch = (ev) => {
          for (const t of ev.changedTouches || []) {
            if (t.identifier === touchId) return t;
          }
          for (const t of ev.touches || []) {
            if (t.identifier === touchId) return t;
          }
          return null;
        };

        const cleanup = () => {
          if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
          }
          window.removeEventListener("touchmove", onTouchMove);
          window.removeEventListener("touchend", onTouchEnd);
          window.removeEventListener("touchcancel", onTouchCancel);
          if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
          ghost = null;
          sourceCell.classList.remove("is-dragging-source");
          if (currentTargetCell) {
            currentTargetCell.classList.remove("is-drop-target");
            currentTargetCell = null;
          }
          grid.classList.remove("is-fav-dragging-active");
        };

        holdTimer = setTimeout(() => {
          holdTimer = null;
          dragging = true;
          grid.classList.add("is-fav-dragging-active");
          sourceCell.classList.add("is-dragging-source");
          try {
            navigator.vibrate?.(18);
          } catch {}
          ghost = createGhostForCell(sourceCell, sourceId, rect, startX, startY, offsetX, offsetY);
        }, TOUCH_LONG_PRESS_MS);

        const onTouchMove = (ev) => {
          const pt = findTouch(ev);
          if (!pt) return;
          if (!dragging) {
            if (Math.hypot(pt.clientX - startX, pt.clientY - startY) > TOUCH_SCROLL_CANCEL_PX) {
              cleanup();
            }
            return;
          }
          if (ev.cancelable) ev.preventDefault();
          if (ghost) {
            ghost.style.transform = `translate3d(${Math.round(pt.clientX - offsetX)}px, ${Math.round(pt.clientY - offsetY)}px, 0) scale(1.04)`;
          }
          currentTargetCell = updateDropTarget(sourceCell, currentTargetCell, pt.clientX, pt.clientY);
        };

        const onTouchEnd = (ev) => {
          if (!findTouch(ev)) return;
          const targetId = currentTargetCell?.getAttribute("data-prog-id") || null;
          const didDrag = dragging;
          cleanup();
          if (didDrag) {
            this._suppressNextGridClick = true;
            setTimeout(() => {
              this._suppressNextGridClick = false;
            }, 250);
            if (targetId && targetId !== sourceId && this.reorderFavorite(sourceId, targetId)) {
              this._refreshTouchViewGrid();
            }
          }
        };

        const onTouchCancel = (ev) => {
          if (!findTouch(ev)) return;
          cleanup();
        };

        window.addEventListener("touchmove", onTouchMove, { passive: false });
        window.addEventListener("touchend", onTouchEnd);
        window.addEventListener("touchcancel", onTouchCancel);
      },
      { passive: true },
    );

    // Desktop mouse drag + explicit ARRANGE mode instant pointer drag
    grid.addEventListener("pointerdown", (e) => {
      if (this.browseMode !== "FAV") return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (e.pointerType !== "mouse" && !this.favArrangeMode) return;
      if (e.target.closest?.(".prog-star, .fav-nudge-btn, .prog-delete-btn")) return;

      const sourceCell = e.target.closest?.(".triton-prog-cell");
      if (!sourceCell || !grid.contains(sourceCell)) return;
      const sourceId = sourceCell.getAttribute("data-prog-id");
      if (!sourceId || this.getOrderedFavoriteIds().length < 2) return;

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = sourceCell.getBoundingClientRect();
      const offsetX = startX - rect.left;
      const offsetY = startY - rect.top;

      let dragging = false;
      let ghost = null;
      let currentTargetCell = null;

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
        ghost = null;
        sourceCell.classList.remove("is-dragging-source");
        if (currentTargetCell) {
          currentTargetCell.classList.remove("is-drop-target");
          currentTargetCell = null;
        }
        grid.classList.remove("is-fav-dragging-active");
      };

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (!dragging) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          dragging = true;
          grid.classList.add("is-fav-dragging-active");
          sourceCell.classList.add("is-dragging-source");
          ghost = createGhostForCell(sourceCell, sourceId, rect, ev.clientX, ev.clientY, offsetX, offsetY);
        }

        if (ev.cancelable) ev.preventDefault();
        if (ghost) {
          ghost.style.transform = `translate3d(${Math.round(ev.clientX - offsetX)}px, ${Math.round(ev.clientY - offsetY)}px, 0) scale(1.04)`;
        }
        currentTargetCell = updateDropTarget(sourceCell, currentTargetCell, ev.clientX, ev.clientY);
      };

      const onUp = (ev) => {
        if (ev.pointerId !== pointerId) return;
        const targetId = currentTargetCell?.getAttribute("data-prog-id") || null;
        const didDrag = dragging;
        cleanup();
        if (didDrag) {
          this._suppressNextGridClick = true;
          setTimeout(() => {
            this._suppressNextGridClick = false;
          }, 80);
          if (targetId && targetId !== sourceId && this.reorderFavorite(sourceId, targetId)) {
            this._refreshTouchViewGrid();
          }
        }
      };

      const onCancel = (ev) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
      };

      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
  }

  _bindMyUserDeleteGestures(grid) {
    if (!grid) return;
    const HOLD_MS = 500;
    const MOVE_CANCEL_PX = 10;

    const isMyUserActive = () =>
      (this.browseMode === "BANKS" && this.activeBankId === "MY_USER") ||
      Boolean(grid.classList?.contains("is-my-user-grid"));

    const triggerHoldDelete = (progId) => {
      try {
        navigator.vibrate?.(18);
      } catch {}
      this._suppressNextGridClick = true;
      setTimeout(() => {
        this._suppressNextGridClick = false;
      }, 250);
      void this._confirmAndDeleteMyUserProgram(progId);
    };

    grid.addEventListener("contextmenu", (e) => {
      if (!isMyUserActive()) return;
      const cell = e.target.closest?.('.triton-prog-cell[data-user-deletable="1"]');
      if (!cell || !grid.contains(cell)) return;
      e.preventDefault();
      const progId = cell.getAttribute("data-prog-id");
      if (progId) void this._confirmAndDeleteMyUserProgram(progId);
    });

    // Dedicated touch long-press so Android WebView pointer cancellation never interrupts a 500ms hold
    grid.addEventListener(
      "touchstart",
      (e) => {
        if (!isMyUserActive()) return;
        if (e.touches.length !== 1) return;
        if (e.target.closest?.(".prog-star, .prog-delete-btn")) return;
        const cell = e.target.closest?.('.triton-prog-cell[data-user-deletable="1"]');
        if (!cell || !grid.contains(cell)) return;
        const progId = cell.getAttribute("data-prog-id");
        if (!progId) return;

        const touch = e.changedTouches?.[0] || e.touches[0];
        if (!touch) return;
        const touchId = touch.identifier;
        const startX = touch.clientX;
        const startY = touch.clientY;
        cell.classList.add("is-hold-deleting");

        const findTouch = (ev) => {
          for (const t of ev.changedTouches || []) {
            if (t.identifier === touchId) return t;
          }
          for (const t of ev.touches || []) {
            if (t.identifier === touchId) return t;
          }
          return null;
        };

        const cleanup = () => {
          clearTimeout(timer);
          cell.classList.remove("is-hold-deleting");
          window.removeEventListener("touchmove", onMove);
          window.removeEventListener("touchend", onEnd);
          window.removeEventListener("touchcancel", onEnd);
        };

        const timer = setTimeout(() => {
          cleanup();
          triggerHoldDelete(progId);
        }, HOLD_MS);

        const onMove = (ev) => {
          const pt = findTouch(ev);
          if (!pt) return;
          if (Math.hypot(pt.clientX - startX, pt.clientY - startY) > MOVE_CANCEL_PX) {
            cleanup();
          }
        };

        const onEnd = (ev) => {
          if (!findTouch(ev)) return;
          cleanup();
        };

        window.addEventListener("touchmove", onMove, { passive: true });
        window.addEventListener("touchend", onEnd);
        window.addEventListener("touchcancel", onEnd);
      },
      { passive: true },
    );

    // Mouse long-press support
    grid.addEventListener("pointerdown", (e) => {
      if (!isMyUserActive()) return;
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if (e.target.closest?.(".prog-star, .prog-delete-btn")) return;
      const cell = e.target.closest?.('.triton-prog-cell[data-user-deletable="1"]');
      if (!cell || !grid.contains(cell)) return;
      const progId = cell.getAttribute("data-prog-id");
      if (!progId) return;

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      cell.classList.add("is-hold-deleting");

      const cleanup = () => {
        clearTimeout(timer);
        cell.classList.remove("is-hold-deleting");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
      };

      const timer = setTimeout(() => {
        cleanup();
        triggerHoldDelete(progId);
      }, HOLD_MS);

      const onMove = (ev) => {
        if (ev.pointerId !== pointerId) return;
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > MOVE_CANCEL_PX) {
          cleanup();
        }
      };

      const onEnd = (ev) => {
        if (ev.pointerId !== pointerId) return;
        cleanup();
      };

      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
    });
  }

  async _confirmAndDeleteMyUserProgram(progId) {
    const item = this._findMyUserProgramById(progId);
    if (!item) return false;

    const kindLabel =
      item._userKind === "bank"
        ? "Imported SF2/WAV"
        : item._userKind === "stage_combi"
          ? "My Combi"
          : "My Split";

    const ok = await CustomModal.confirm(
      "Delete Patch?",
      `Delete "${item.name}" (${kindLabel})? This cannot be undone.`,
      { confirmLabel: "DELETE", cancelLabel: "CANCEL" },
    );
    if (!ok) return false;

    let deleted = false;
    try {
      if (item._userKind === "bank") {
        const bankId = progId.slice("user_bank:".length);
        const res = await rustBridge.deleteUserBank(bankId);
        if (res && res.ok === false) {
          announceStatus(`Could not delete ${item.name}`);
          return false;
        }
        unregisterUserBank(bankId);
        window.dispatchEvent(new CustomEvent("sg-user-banks-changed"));
        deleted = true;
      } else if (item._userKind === "stage_combi") {
        const patchId = progId.slice("user_stage:".length);
        await patchStorage.deletePatch(patchId);
        this._userStagePatches = (this._userStagePatches || []).filter((p) => p?.id !== patchId);
        window.dispatchEvent(new CustomEvent("sg-user-patches-changed"));
        deleted = true;
      } else if (item._userKind === "split") {
        const splitId = progId.slice("user_split:".length);
        deleted = Boolean(splitPresetStore.deletePreset(splitId));
        if (deleted) window.dispatchEvent(new CustomEvent("sg-split-presets-changed"));
      }
    } catch (err) {
      console.warn("[Triton] Failed to delete MY USER item:", err);
      return false;
    }

    if (!deleted) return false;

    // Remove deleted patch from favorites if starred
    if (this.favoriteIds?.has(progId)) {
      this.favoriteIds.delete(progId);
      if (Array.isArray(this.favoriteOrder)) {
        this.favoriteOrder = this.favoriteOrder.filter((id) => id !== progId);
      }
      this._saveFavorites();
    }

    // Safe fallback if currently active patch was deleted
    const fallbackProg = TRITON_BANKS.USER_A?.programs?.[0];
    if (this.activeProg?.id === progId && fallbackProg) {
      this.selectProgramById?.(fallbackProg.id);
    }

    this._gridCellCache = null;
    await this._refreshMyUserBank(false);
    this.render();
    announceStatus(`Deleted "${item.name}"`);
    return true;
  }

  bindProgramGrid() {
    const arrangeBtn = this.container?.querySelector("#triton-fav-arrange-btn");
    if (arrangeBtn && arrangeBtn.dataset.bound !== "1") {
      arrangeBtn.dataset.bound = "1";
      arrangeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.favArrangeMode = !this.favArrangeMode;
        this._refreshTouchViewGrid();
      });
    }

    const grid = this.container?.querySelector(".touchview-program-grid");
    if (!grid || grid.dataset.delegatedBound === "1") return;
    grid.dataset.delegatedBound = "1";

    this._bindFavPointerDrag(grid);
    this._bindMyUserDeleteGestures(grid);

    grid.addEventListener("keydown", (e) => {
      const delBtn = e.target.closest?.(".prog-delete-btn");
      if (delBtn && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        e.stopPropagation();
        const progId = delBtn.getAttribute("data-delete-prog-id");
        if (progId) void this._confirmAndDeleteMyUserProgram(progId);
        return;
      }
      const nudgeBtn = e.target.closest?.(".fav-nudge-btn");
      if (nudgeBtn && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        e.stopPropagation();
        nudgeBtn.click();
      }
    });

    grid.addEventListener("click", (e) => {
      if (this._suppressNextGridClick) {
        this._suppressNextGridClick = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      const deleteEl = e.target.closest?.(".prog-delete-btn");
      if (deleteEl && grid.contains(deleteEl)) {
        e.preventDefault();
        e.stopPropagation();
        const delId = deleteEl.getAttribute("data-delete-prog-id");
        if (delId) void this._confirmAndDeleteMyUserProgram(delId);
        return;
      }

      const nudgeEl = e.target.closest?.(".fav-nudge-btn");
      if (nudgeEl && grid.contains(nudgeEl)) {
        e.preventDefault();
        e.stopPropagation();
        if (nudgeEl.classList.contains("is-disabled")) return;
        const favId = nudgeEl.getAttribute("data-fav-id");
        const delta = Number(nudgeEl.getAttribute("data-fav-move")) || 0;
        if (favId && delta && this.moveFavorite(favId, delta)) {
          this._refreshTouchViewGrid();
        }
        return;
      }

      const starEl = e.target.closest?.(".prog-star");
      if (starEl && grid.contains(starEl)) {
        e.preventDefault();
        e.stopPropagation();
        const favId =
          starEl.getAttribute("data-fav-id") ||
          starEl.closest?.(".triton-prog-cell")?.getAttribute("data-prog-id");
        if (favId) {
          const isNowFav = this.toggleFavorite(favId);
          starEl.classList.toggle("is-fav", isNowFav);
          animateFavPop(starEl, isNowFav);
          if (this.browseMode === "FAV") {
            this._refreshTouchViewGrid();
          }
        }
        return;
      }

      // In Arrange Mode, tapping the card body still lets you audition the patch!

      const cell = e.target.closest?.(".triton-prog-cell");
      if (!cell || !grid.contains(cell)) return;
      e.preventDefault();
      e.stopPropagation();

      this._setProgramGridFocus(grid, cell);

      const progId = cell.getAttribute("data-prog-id");
      if (!progId) return;

      // COMBI bank or Combi cell inside INSTRUMENTS / FAV mode: trigger 4-timbre stack + update LCD
      if (
        Boolean(COMBI_PRESETS[progId]) &&
        (this.isCombiBank() || this.browseMode === "INSTRUMENTS" || this.browseMode === "FAV")
      ) {
        const cp = COMBI_PRESETS[progId];
        if (cp) {
          this.activeBankId = "COMBI";
          this.activeProg = cp;
          this._persistSelection();
          this._suppressAutoBankSwitch = true;
          try {
            multiLayerEngine.setCombiPreset(progId);
            this.updateLcdAndGridHighlight(progId, cp.name, "BANK: COMBI", `CATEGORY: ${(cp.category || "COMBI").toUpperCase()}`);
            announceStatus(`Sound selected: ${cp.name}`);
          } finally {
            setTimeout(() => { this._suppressAutoBankSwitch = false; }, 120);
          }
        }
        return;
      }

      let sourceBankId = this.activeBankId;
      let prog = null;
      const userProg = this._findMyUserProgramById(progId);
      if (userProg) {
        sourceBankId = "MY_USER";
        prog = userProg;
      }
      if (!prog && this.browseMode !== "INSTRUMENTS") {
        const currentBank = TRITON_BANKS[this.activeBankId] || TRITON_BANKS.USER_A;
        prog = (currentBank.programs || []).find(p => p.id === progId) || null;
      }
      if (!prog) {
        for (const bid of CANONICAL_SOLO_BANK_IDS) {
          const bank = TRITON_BANKS[bid];
          const found = (bank?.programs || []).find(p => p.id === progId);
          if (found) {
            sourceBankId = bid;
            prog = found;
            break;
          }
        }
      }
      if (!prog) {
        for (const [bid, bank] of Object.entries(TRITON_BANKS)) {
          const found = (bank?.programs || []).find(p => p.id === progId);
          if (found) {
            sourceBankId = bid;
            prog = found;
            break;
          }
        }
      }

      if (prog) {
        this.activeBankId = sourceBankId;
        this.activeProg = prog;
        this._persistSelection();
        this._suppressAutoBankSwitch = true;
        try {
          this.applyTritonProgram(prog, true);
          this.updateLcdAndGridHighlight(
            prog.id,
            prog.name,
            `BANK: ${sourceBankId.replace("_", " ")} ${prog.num || ""}`,
            `CATEGORY: ${(prog.category || "").toUpperCase()}`
          );
          try { getComponent("gigHud")?.syncSoundDisplay?.(); } catch (_e) {}
          announceStatus(`Sound selected: ${prog.name}`);
        } finally {
          setTimeout(() => { this._suppressAutoBankSwitch = false; }, 120);
        }
      }
    });
    grid.addEventListener("focusin", e => {
      const cell = e.target.closest?.(".triton-prog-cell");
      if (!cell || !grid.contains(cell)) return;
      this._setProgramGridFocus(grid, cell);
    });
    grid.addEventListener("keyup", e => {
      if (e.key !== " ") return;
      const cell = e.target.closest?.(".triton-prog-cell");
      if (!cell || this._pendingSpaceProgramCell !== cell) return;
      e.preventDefault();
      e.stopPropagation();
      this._pendingSpaceProgramCell = null;
      cell.click();
    });
    grid.addEventListener("focusout", e => {
      if (this._pendingSpaceProgramCell === e.target) {
        this._pendingSpaceProgramCell = null;
      }
    });
    grid.addEventListener("keydown", e => {
      const cell = e.target.closest?.(".triton-prog-cell");
      if (!cell || !grid.contains(cell)) return;

      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) cell.click();
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) this._pendingSpaceProgramCell = cell;
        return;
      }

      const cells = Array.from(grid.querySelectorAll(".triton-prog-cell"));
      const index = cells.indexOf(cell);
      if (index < 0 || cells.length === 0) return;

      let nextIndex;
      switch (e.key) {
        case "ArrowLeft":
          nextIndex = Math.max(0, index - 1);
          break;
        case "ArrowRight":
          nextIndex = Math.min(cells.length - 1, index + 1);
          break;
        case "ArrowUp":
          nextIndex = Math.max(0, index - this._getProgramGridColumnCount(grid));
          break;
        case "ArrowDown":
          nextIndex = Math.min(
            cells.length - 1,
            index + this._getProgramGridColumnCount(grid),
          );
          break;
        case "Home":
          nextIndex = 0;
          break;
        case "End":
          nextIndex = cells.length - 1;
          break;
        default:
          return;
      }

      e.preventDefault();
      e.stopPropagation();
      this._setProgramGridFocus(grid, cells[nextIndex], true);
    });
  }

  bindFastScroll() {
    const grid = this.container?.querySelector(".touchview-program-grid");
    if (!grid) return;
    grid.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          grid.scrollTop += e.deltaY * 1.5;
        }
      },
      { passive: false }
    );
  }

  selectProgramById(progId) {
    if (!progId) return;

    // Check COMBI presets
    if (COMBI_PRESETS[progId]) {
      const cp = COMBI_PRESETS[progId];
      this.activeBankId = "COMBI";
      this.activeProg = cp;
      if (this.browseMode === "INSTRUMENTS") {
        this.activeInstrumentCat = "layered";
        try {
          localStorage.setItem("soundgig_triton_active_instrument_cat", "layered");
        } catch (_e) {}
      }
      this._persistSelection();
      this._suppressAutoBankSwitch = true;
      try {
        this.updateLcdAndGridHighlight(progId, cp.name, "BANK: COMBI", `CATEGORY: ${(cp.category || "COMBI").toUpperCase()}`);
        multiLayerEngine.setCombiPreset(progId);
      } finally {
        setTimeout(() => { this._suppressAutoBankSwitch = false; }, 120);
      }
      return;
    }

    // Check MY USER presets (saved Stage Combis, saved Splits, imported SF2/WAV banks)
    const userProg = this._findMyUserProgramById(progId);
    if (userProg) {
      this.activeBankId = "MY_USER";
      this.activeProg = userProg;
      this._persistSelection();
      this._suppressAutoBankSwitch = true;
      try {
        this.updateLcdAndGridHighlight(
          userProg.id,
          userProg.name,
          `BANK: MY USER ${userProg.num || ""}`,
          `CATEGORY: ${(userProg.category || "").toUpperCase()}`,
        );
        this.applyTritonProgram(userProg, true);
        try { getComponent("gigHud")?.syncSoundDisplay?.(); } catch (_e) {}
      } finally {
        setTimeout(() => { this._suppressAutoBankSwitch = false; }, 120);
      }
      return;
    }

    // Check TRITON_BANKS (prioritize canonical bank IDs)
    for (const bankId of CANONICAL_SOLO_BANK_IDS) {
      const bank = TRITON_BANKS[bankId];
      if (!bank) continue;
      const prog = (bank.programs || []).find(p => p.id === progId);
      if (prog) {
        this.activeBankId = bankId;
        this.activeProg = prog;
        if (this.browseMode === "INSTRUMENTS") {
          this.activeInstrumentCat = classifyPatchInstrument({ ...prog, bankId });
          try {
            localStorage.setItem(
              "soundgig_triton_active_instrument_cat",
              this.activeInstrumentCat
            );
          } catch (_e) {}
        }
        this._persistSelection();
        this._suppressAutoBankSwitch = true;
        try {
          this.updateLcdAndGridHighlight(prog.id, prog.name, `BANK: ${this.activeBankId.replace("_", " ")} ${prog.num || ""}`, `CATEGORY: ${(prog.category || "").toUpperCase()}`);
          this.applyTritonProgram(prog, true);
          try { getComponent("gigHud")?.syncSoundDisplay?.(); } catch (_e) {}
        } finally {
          setTimeout(() => { this._suppressAutoBankSwitch = false; }, 120);
        }
        return;
      }
    }
  }

  /**
   * Reconciles `activeProg` and the LCD/grid selection after an in-place
   * Global Undo/Redo or live gig restore. Must run before FX memory recall
   * and `gigHud.syncSoundDisplay()` so the top HUD combobox never shows a
   * stale Triton program.
   */
  reconcileActiveProgFromRestoredState() {
    let savedBank = "";
    let savedProgId = null;
    try {
      savedBank = localStorage.getItem("soundgig_triton_active_bank") || "";
      savedProgId = localStorage.getItem("soundgig_triton_active_prog_id");
    } catch (_e) {}

    let savedProg = null;
    if (savedBank === "COMBI") {
      if (savedProgId && COMBI_PRESETS[savedProgId]) {
        savedProg = COMBI_PRESETS[savedProgId];
      }
    } else if (savedBank && TRITON_BANKS[savedBank]) {
      const bankProgs = TRITON_BANKS[savedBank].programs || [];
      if (savedProgId) {
        savedProg = bankProgs.find((p) => p.id === savedProgId) || null;
      }
    }

    if (multiLayerEngine.isSplitMode) {
      this.activeProg = null;
    } else if (multiLayerEngine.isCombiMode && multiLayerEngine.activeCombi) {
      this.activeProg = multiLayerEngine.activeCombi;
      if (COMBI_PRESETS[multiLayerEngine.activeCombi.id]) {
        this.activeBankId = "COMBI";
      }
    } else if (
      multiLayerEngine.isTritonVaMode &&
      multiLayerEngine.activeTritonVaProg
    ) {
      this.activeProg = multiLayerEngine.activeTritonVaProg;
    } else if (!multiLayerEngine.isCombiMode && multiLayerEngine.activeSingleInst) {
      if (savedProg) {
        const resolved = resolveTritonProgram(savedProg);
        const initInstKey =
          (resolved?.type === "pcm" ? resolved.instKey : null) ||
          savedProg.instId ||
          null;
        const canonicalInit =
          initInstKey && typeof multiLayerEngine.resolveBankKey === "function"
            ? multiLayerEngine.resolveBankKey(initInstKey)
            : initInstKey;
        const canonicalActive =
          typeof multiLayerEngine.resolveBankKey === "function"
            ? multiLayerEngine.resolveBankKey(multiLayerEngine.activeSingleInst)
            : multiLayerEngine.activeSingleInst;
        if (canonicalInit && canonicalInit === canonicalActive) {
          this.activeProg = savedProg;
          if (savedBank) this.activeBankId = savedBank;
        } else {
          this.activeProg = null;
        }
      } else {
        this.activeProg = null;
      }
    } else {
      this.activeProg = null;
    }

    if (this.activeProg) {
      this.focusedProgramId = this.activeProg.id;
      this._restoreEasyEditForProg?.(this.activeProg);
      this.updateLcdAndGridHighlight(
        this.activeProg.id,
        this.activeProg.name,
        this.activeBankId === "COMBI"
          ? "BANK: COMBI"
          : `BANK: ${(this.activeBankId || "RIG").replace("_", " ")} ${this.activeProg.num || ""}`.trim(),
        `CATEGORY: ${(this.activeProg.category || "").toUpperCase()}`,
      );
    } else {
      this.syncLcdFromRigSelection?.();
    }
  }

  applyTritonProgram(prog, _isUserExplicit = false) {
    if (!prog) return;
    try {
      this._applyTritonProgramBody(prog, _isUserExplicit);
    } finally {
      if (_isUserExplicit && prog.id) {
        recordSessionEvent(
          "patch",
          `Program selected: ${prog.name || prog.id}`,
          { programId: prog.id },
        );
      }
    }
  }

  _applyTritonProgramBody(prog, _isUserExplicit = false) {
    if (!prog) return;
    this._restoreEasyEditForProg(prog);
    if (_isUserExplicit && prog.id && prog.name) {
      this._recordRecentProg(prog);
    }

    if (prog._userKind === "stage_combi" && prog._payload?.data?.layers) {
      const p = prog._payload;
      try {
        if (p.id) localStorage.setItem("soundgig_active_patch_id", p.id);
      } catch (_e) {}
      multiLayerEngine.layers = JSON.parse(JSON.stringify(p.data.layers)).map((l) => ({
        ...l,
        name: getTimbreDisplayName(l.inst, l.name),
      }));
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.isDualLayerActive = false;
      multiLayerEngine.isSplitMode = false;
      multiLayerEngine.isTritonVaMode = false;
      multiLayerEngine.activeTritonVaProg = null;
      multiLayerEngine.isSynthMode = false;
      multiLayerEngine.activeCombi = { id: p.id || "custom", name: p.name || "Custom Combi" };
      if (typeof multiLayerEngine._resolveLayerVaProgs === "function") {
        multiLayerEngine._resolveLayerVaProgs(multiLayerEngine.layers);
      }
      if (multiLayerEngine.pcmEngine && typeof multiLayerEngine.pcmEngine.preloadInstrument === "function") {
        multiLayerEngine.layers.forEach((layer) => {
          if (layer.inst && !layer.inst.startsWith("va:")) {
            const key = multiLayerEngine.resolveBankKey(layer.inst);
            multiLayerEngine.pcmEngine.preloadInstrument(key)?.catch?.(() => {});
          }
        });
      }
      multiLayerEngine.syncLayerFx?.();
      multiLayerEngine.syncPinnedInstruments?.();
      multiLayerEngine.notifyLayerChange?.();
      multiLayerEngine.notifySplitChange?.();
      if (rustBridge.enabled) rustBridge.syncPatchNow(multiLayerEngine);
      if (audioCore.fxRack) {
        if (typeof audioCore.fxRack.beginProgramFxUpdate === "function") {
          audioCore.fxRack.beginProgramFxUpdate();
          try {
            applyCustomPatchFx(audioCore.fxRack, p.data);
          } finally {
            audioCore.fxRack.endProgramFxUpdate?.();
          }
        }
      } else {
        try { syncActivePatchFxMemory({ forceRecall: true }); } catch (_e) {}
      }
      return;
    }
    if (prog._userKind === "split" && prog._payload) {
      try {
        localStorage.removeItem("soundgig_active_patch_id");
      } catch (_e) {}
      splitPresetStore.applyToEngine(prog._payload, multiLayerEngine, "user");
      if (rustBridge.enabled) rustBridge.syncPatchNow(multiLayerEngine);
      if (audioCore.fxRack?.beginProgramFxUpdate) {
        audioCore.fxRack.beginProgramFxUpdate();
        audioCore.fxRack.endProgramFxUpdate?.();
      } else {
        try { syncActivePatchFxMemory({ forceRecall: true }); } catch (_e) {}
      }
      return;
    }
    if (prog._userKind === "bank" && prog._payload?.id) {
      try {
        localStorage.removeItem("soundgig_active_patch_id");
      } catch (_e) {}
      multiLayerEngine.setSingleInstrument?.(prog._payload.id);
      if (rustBridge.enabled) rustBridge.syncPatchNow(multiLayerEngine);
      if (audioCore.fxRack?.beginProgramFxUpdate) {
        audioCore.fxRack.beginProgramFxUpdate();
        audioCore.fxRack.endProgramFxUpdate?.();
      } else {
        try { syncActivePatchFxMemory({ forceRecall: true }); } catch (_e) {}
      }
      return;
    }

    const fxRack = audioCore.fxRack;
    const prevDefer = fxRack ? Boolean(fxRack._deferPresetChangeCallback) : false;
    if (fxRack) fxRack._deferPresetChangeCallback = true;
    try {
      if (prog.m1Type) {
        this.applyM1Program(prog);
      } else if (prog.eosType) {
        this.applyYamahaEosProgram(prog);
      } else if (prog.userType) {
        this.applyUserBankProgram(prog);
      } else {
        const resolved = resolveTritonProgram(prog);
        if (prog.instId === "sax_funk_stab") {
          // Real Funk Horn Section: 88-key Alto Sax + Brass Section punch
          multiLayerEngine.isCombiMode = true;
          multiLayerEngine.activeCombi = null;
          multiLayerEngine.isSynthMode = false;
          multiLayerEngine.isTritonVaMode = false;
          multiLayerEngine.layers = [
            { id: 0, name: "Funk Lead Alto Sax", inst: "alto_sax", fx: "clean", gain: 0.95, pan: -0.06, oct: 0, minVel: 1, maxVel: 127, enabled: true },
            { id: 1, name: "Tight Funk Brass", inst: "brass_section", fx: "clean", gain: 0.62, pan: 0.06, oct: 0, minVel: 1, maxVel: 127, enabled: true },
            { id: 2, name: "Layer 3", inst: "tenor_sax", fx: "clean", gain: 0.45, pan: 0, oct: -1, minVel: 1, maxVel: 127, enabled: false },
            { id: 3, name: "Layer 4", inst: "electric_piano_1", fx: "clean", gain: 0.35, pan: 0, oct: 0, minVel: 1, maxVel: 127, enabled: false },
          ];
          multiLayerEngine.init();
          multiLayerEngine.syncLayerFx();
          multiLayerEngine.notifyLayerChange();
        } else if (resolved && resolved.type === "pcm") {
          const hasEnvOpts =
            typeof prog.attack === "number" ||
            typeof prog.release === "number" ||
            typeof prog.cutoff === "number";
          multiLayerEngine.setSingleInstrument(
            resolved.instKey,
            hasEnvOpts
              ? {
                  attackS: prog.attack,
                  releaseS: prog.release,
                  cutoffHz: prog.cutoff,
                }
              : null,
          );
        } else if (resolved && resolved.type === "va") {
          multiLayerEngine.setTritonVaProgram(prog);
        } else if (prog.osc1 || prog.osc2) {
          multiLayerEngine.setTritonVaProgram(prog);
        } else {
          multiLayerEngine.setSingleInstrument("acoustic_grand_piano");
        }

        // Configure matched KORG TRITON IFX & MFX Routing
        if (audioCore.fxRack) {
          this.applyIfxMfx(prog);
        }
      }

      // Presets may declare a quiet sustained layer (e.g. shimmering strings
      // under a lofi/jazz program). Applied last so it survives the FX reset
      // above, and only ever removed if we were the ones who enabled it — a
      // manual LAYER toggle in the GIG HUD must not be switched off silently.
      this._applyPresetLayer(prog);

      // Final loudness stage: equalize perceived output level across presets with
      // a pure master volume trim that compensates each preset's FX staging
      // (EQ boosts, compressor makeup, delay/reverb tails) — no tone changes.
      this._applyPresetLevel(prog);
    } finally {
      if (fxRack) fxRack._deferPresetChangeCallback = prevDefer;
    }

    // Recall any saved or working FX ONCE after factory FX + preset trim so
    // recalled presetTrim is never overwritten and native Rust syncs once.
    if (audioCore.fxRack && typeof audioCore.fxRack.onPresetChangeCallback === "function") {
      audioCore.fxRack.onPresetChangeCallback();
    } else {
      try { syncActivePatchFxMemory({ forceRecall: true }); } catch (_e) {}
    }

    // If user is currently looking at the IFX/MFX tab, update live display
    // after recall so it reflects the active (factory or recalled) FX state.
    if (audioCore.fxRack && this.activeSubTab === "IFX/MFX") {
      const tv = this.container.querySelector(".touchview-screen");
      if (tv) {
        tv.innerHTML = this.renderIfxMfxMatrix();
        this.bindIfxMfxControls();
      }
      this.syncFxPowerButtons();
    }
  }

  _applyPresetLayer(prog) {
    const layer = prog && prog.layer;
    if (layer && layer.inst) {
      multiLayerEngine.setDualLayerInstrument(layer.inst);
      multiLayerEngine.setLayerGain(
        1,
        typeof layer.gain === "number" ? layer.gain : 0.3,
      );
      if (typeof layer.oct === "number") {
        multiLayerEngine.setLayerOctave(1, layer.oct);
      }
      if (layer.fx) multiLayerEngine.setLayerFx(1, layer.fx);
      this._presetLayerOwned = true;
    } else if (this._presetLayerOwned) {
      this._presetLayerOwned = false;
      multiLayerEngine.setDualLayerEnabled(false);
    }
  }

  _applyPresetLevel(prog) {
    const fx = audioCore.fxRack;
    if (!fx || !prog) return;

    let level = 1.0;
    if (typeof prog.level === "number") {
      level = prog.level;
    } else if (prog.eosType && Y_EOS_PRESET_LEVELS && Y_EOS_PRESET_LEVELS[prog.eosType] !== undefined) {
      level = Y_EOS_PRESET_LEVELS[prog.eosType];
    } else if (prog.userType && Y_EOS_PRESET_LEVELS && Y_EOS_PRESET_LEVELS[prog.userType] !== undefined) {
      level = Y_EOS_PRESET_LEVELS[prog.userType];
    } else if ((prog.name || "").includes("Euro Hit")) {
      level = 0.74;
    } else {
      const cat = (prog.category || "").toLowerCase();
      if (/(bass|sub|acid|electro)/i.test(cat)) level = 0.78;
      else if (/(brass|horn)/i.test(cat)) level = 0.80;
      else if (/(lead|trance|dance|disco|rave|stab|hit)/i.test(cat)) level = 0.84;
      else if (/(bar|kalimba|woodwind|flute)/i.test(cat)) level = 0.95;
      else if (/(pad|string|choir|vocal|ambient|cinematic|drone|robot)/i.test(cat)) level = 0.92;
      else if (/(organ)/i.test(cat)) level = 0.88;
      else if (/(guitar)/i.test(cat)) level = 0.88;
      else level = 0.95;
    }

    fx.setPresetTrim(Math.max(0.45, Math.min(1.0, level)));
  }

  applyIfxMfx(prog) {
    const fx = audioCore.fxRack;
    if (!fx) return;
    const ifx = (prog.ifx || "").toLowerCase();
    const mfx = (prog.mfx || "").toLowerCase();
    const name = (prog.name || "").toLowerCase();
    const cat = (prog.category || "").toLowerCase();

    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (e) {}

    // Batch all setBypass calls under beginProgramFxUpdate so in-flight async
    // presets are invalidated, every FX unit (incl. shimmer & piano acoustics)
    // is cleanly bypassed/reset, and native Rust syncs once at the end.
    if (typeof fx.beginProgramFxUpdate === "function") {
      fx.beginProgramFxUpdate();
    } else {
      fx._bootstrapping = true;
      fx.resetAllEffects?.();
    }
    try {

    // Healthy default trim & subtle studio hall baseline
    fx.setPresetTrim(1.0);
    fx.reverb?.setBypass(false);
    fx.reverb?.setMix(0.12);
    fx.reverb?.setDecay(1.6);
    fx.masterEq?.setLowGain(0);
    fx.masterEq?.setMidGain(0);
    fx.masterEq?.setHighGain(0);

    // Tailored character shaping for the 6 Genuine Saxophone varieties
    if (prog.instId === "sax_genuine_solo") {
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.24);
      fx.reverb?.setDecay(2.2);
      fx.masterEq?.setMidGain(1.2);
      fx.masterEq?.setHighGain(1.6);
      return;
    } else if (prog.instId === "sax_sensual") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.32);
      fx.chorus?.setRate(0.7);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.30);
      fx.reverb?.setDecay(2.8);
      fx.masterEq?.setLowGain(2.4);
      fx.masterEq?.setHighGain(-1.5);
      return;
    } else if (prog.instId === "sax_blues_growl") {
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.32);
      fx.tube?.setMix(0.40);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.16);
      fx.reverb?.setDecay(1.4);
      fx.masterEq?.setMidGain(3.0);
      fx.masterEq?.setHighGain(0.8);
      return;
    } else if (prog.instId === "sax_funk_stab") {
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.14);
      fx.reverb?.setDecay(1.2);
      fx.masterEq?.setMidGain(1.5);
      fx.masterEq?.setHighGain(2.4);
      return;
    } else if (prog.instId === "sax_fall") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.22);
      fx.chorus?.setRate(0.9);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.28);
      fx.reverb?.setDecay(2.6);
      fx.masterEq?.setHighGain(2.0);
      return;
    } else if (prog.instId === "sax_scoop") {
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.16);
      fx.tube?.setMix(0.22);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(1.7);
      fx.masterEq?.setLowGain(2.0);
      fx.masterEq?.setHighGain(-0.8);
      return;
    }

    const has = (s) => ifx.includes(s) || mfx.includes(s) || name.includes(s);
    const isPureSinePreset = name.includes("sine") || (prog.osc1 === "sine" && prog.osc2 === "sine");

    // 1. DYNAMICS & COMPRESSION PRESETS
    if (
      !isPureSinePreset &&
      (has("compressor") ||
      has("limiter") ||
      has("punch") ||
      cat.includes("percussion") ||
      cat.includes("drum") ||
      name.includes("fat brass") ||
      name.includes("velo piano") ||
      name.includes("piano 16") ||
      name.includes("pick bass") ||
      name.includes("beatbox"))
    ) {
      fx.compressor?.setBypass(false);
      if (cat.includes("percussion") || cat.includes("drum") || name.includes("beatbox")) {
        // Punchy fast drum bus compression
        fx.compressor?.setThreshold(-20);
        fx.compressor?.setRatio(6.0);
        fx.compressor?.setAttack(0.008);
        fx.compressor?.setRelease(0.12);
        fx.compressor?.setMakeup(1.45);
        fx.compressor?.setMix(0.85);
      } else if (name.includes("bass") || cat.includes("bass")) {
        // Tight, leveled bass control
        fx.compressor?.setThreshold(-24);
        fx.compressor?.setRatio(4.5);
        fx.compressor?.setAttack(0.015);
        fx.compressor?.setRelease(0.18);
        fx.compressor?.setMakeup(1.35);
        fx.compressor?.setMix(0.80);
      } else if (name.includes("rock piano") || name.includes("compressed rock") || (prog.instId && prog.instId.includes("rock_piano"))) {
        // Iconic Korg X5D / AI2 Compressed Rock Piano: aggressive hammer bite, punchy ratio, and wide presence
        fx.compressor?.setThreshold(-22);
        fx.compressor?.setRatio(5.5);
        fx.compressor?.setAttack(0.005);
        fx.compressor?.setRelease(0.16);
        fx.compressor?.setMakeup(1.45);
        fx.compressor?.setMix(0.92);
        fx.masterEq?.setLowGain(1.8);
        fx.masterEq?.setMidGain(-1.2);
        fx.masterEq?.setHighGain(2.8);
        fx.stereoWidener?.setBypass(false);
        fx.stereoWidener?.setWidth(1.35);
        fx.reverb?.setBypass(false);
        fx.reverb?.setMix(0.16);
        fx.reverb?.setDecay(1.9);
      } else if (name.includes("piano") || cat.includes("keyboard")) {
        // Transparent acoustic piano sustain and peak leveling
        fx.compressor?.setThreshold(-18);
        fx.compressor?.setRatio(3.0);
        fx.compressor?.setAttack(0.025);
        fx.compressor?.setRelease(0.25);
        fx.compressor?.setMakeup(1.25);
        fx.compressor?.setMix(0.75);
      } else {
        // Bold brass and lead dynamics
        fx.compressor?.setThreshold(-22);
        fx.compressor?.setRatio(4.0);
        fx.compressor?.setAttack(0.012);
        fx.compressor?.setRelease(0.20);
        fx.compressor?.setMakeup(1.30);
        fx.compressor?.setMix(0.80);
      }
    }

    // 2. RETRO BITCRUSHER & DECIMATOR PRESETS
    if (
      has("decimat") ||
      has("bit") ||
      has("glitch") ||
      has("chiptune") ||
      has("bionic") ||
      has("lfo trance") ||
      has("techno phonic") ||
      has("slap synth bass")
    ) {
      fx.bitcrusher?.setBypass(false);
      if (has("bionic") || has("glitch")) {
        // Heavy 4-bit crunchy alien foldback
        fx.bitcrusher?.setBits(4);
        fx.bitcrusher?.setDownsample(3800);
        fx.bitcrusher?.setDrive(2.0);
        fx.bitcrusher?.setMix(0.80);
      } else if (has("techno phonic") || has("lfo trance")) {
        // Classic 8-bit DAC bite and downsampled resonance
        fx.bitcrusher?.setBits(8);
        fx.bitcrusher?.setDownsample(7000);
        fx.bitcrusher?.setDrive(1.3);
        fx.bitcrusher?.setMix(0.65);
      } else {
        // 10-bit vintage sampler character
        fx.bitcrusher?.setBits(10);
        fx.bitcrusher?.setDownsample(9500);
        fx.bitcrusher?.setDrive(1.2);
        fx.bitcrusher?.setMix(0.50);
      }
    }

    // 3. HAAS STEREO SPATIAL WIDENER PRESETS
    if (
      has("dimension") ||
      has("wide") ||
      has("spatial") ||
      has("universe") ||
      has("nimbus") ||
      has("ooh-ahh") ||
      has("ooh_ahh") ||
      has("chair of light") ||
      has("angelic") ||
      has("12-string") ||
      has("abletunes") ||
      has("chime") ||
      has("tubular") ||
      cat.includes("choir")
    ) {
      fx.stereoWidener?.setBypass(false);
      if (prog.instId === "abletunes_upright" || name.includes("upright")) {
        // Upright samples already carry strong L/R stereo spread; moderate width keeps chords out of soft_limit.
        fx.stereoWidener?.setWidth(1.25);
        fx.stereoWidener?.setHaasDelay(16);
        fx.stereoWidener?.setMix(0.55);
      } else {
        fx.stereoWidener?.setWidth(1.6);
        fx.stereoWidener?.setHaasDelay(20);
        fx.stereoWidener?.setMix(0.80);
      }
    }

    // 4. OVERDRIVE & TUBE SATURATION
    if (has("overdrive") || has("distortion") || has(" tube")) {
      fx.tube?.setBypass(false);
      const isDistOrFeedbackGuitar = prog.id === "A037" || prog.id === "A042" || name.includes("feedback guitar") || name.includes("distortionguitar");
      if (isDistOrFeedbackGuitar) {
        // Authentic guitar crunch: warm tube drive without runaway feedback screech
        fx.tube?.setDrive(0.20);
        fx.tube?.setTone(4200);
        fx.tube?.setMix(0.35);
      } else if (has("distortion")) {
        fx.tube?.setDrive(0.48);
        fx.tube?.setTone(6200);
        fx.tube?.setMix(0.55);
      } else {
        fx.tube?.setDrive(0.32);
        fx.tube?.setTone(5500);
        fx.tube?.setMix(0.55);
      }
    }

    // 5. MODULATION
    if (has("phaser")) {
      fx.phaser?.setBypass(false);
      fx.phaser?.setRate(1.0);
      fx.phaser?.setMix(0.35);
    }
    if (has("flanger")) {
      fx.flanger?.setBypass(false);
      fx.flanger?.setRate(0.45);
      fx.flanger?.setMix(0.35);
    }
    if (has("chorus") || has("ensemble")) {
      fx.chorus?.setBypass(false);
      if (prog.id === "A025" || prog.instId === "sc55_phantom_ep") {
        // sc55_phantom_ep already carries wide baked-in stereo modulation; keep chorus subtle.
        fx.chorus?.setRate(0.75);
        fx.chorus?.setDepth(0.45);
        fx.chorus?.setMix(0.24);
      } else {
        fx.chorus?.setRate(0.85);
        fx.chorus?.setDepth(0.75);
        fx.chorus?.setMix(0.40);
      }
    }
    if (has("rotary")) {
      fx.rotary?.setBypass(false);
      fx.rotary?.setMix(0.50);
    }
    if (has("pan")) {
      fx.autopan?.setBypass(false);
      fx.autopan?.setRate(1.2);
      fx.autopan?.setDepth(0.55);
    }
    if (has("tremolo") && !has("pan")) {
      fx.tremolo?.setBypass(false);
      fx.tremolo?.setDepth(0.45);
      fx.tremolo?.setMix(0.40);
    }

    // 6. DELAYS & ECHOES — intentionally kept bypassed on factory patch loads so
    // performers never get unexpected repeating echoes; users can enable Delay in the FX tab.

    // 7. REVERBS
    if (has("spring")) {
      fx.springReverb?.setBypass(false);
      fx.springReverb?.setMix(0.35);
      fx.springReverb?.setDecay(2.2);
    }
    if (has("gated")) {
      fx.gatedReverb?.setBypass(false);
      fx.gatedReverb?.setMix(0.38);
    } else if (has("cathedral") || has("hall")) {
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(2.2);
    } else if (has("plate") || has("room")) {
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.16);
      fx.reverb?.setDecay(1.5);
    }

    // 8. TAPE & VINYL
    if (has("tape") && !has("tape delay")) {
      fx.tapeSat?.setBypass(false);
      fx.tapeSat?.setDrive(0.32);
      fx.tapeSat?.setWarmth(0.65);
    }
    if (has("vinyl") || has("lofi") || has("lo-fi") || has("crackle")) {
      fx.vinylLoFi?.setBypass(false);
      fx.vinylLoFi?.setWobble(0.45);
      fx.vinylLoFi?.setMix(0.60);
    }

    // 9. TALKBOX & AUTO-WAH
    if (has("auto-wah") || has("wah") || has("clavinet")) {
      fx.autoWah?.setBypass(false);
      fx.autoWah?.setSensitivity(1.0);
      fx.autoWah?.setResonance(2.2);
    }
    if (has("talkbox") || has("throats")) {
      fx.talkbox?.setBypass(false);
      fx.talkbox?.setMix(1.0);
    }

    // 10. STUDIO EQ ENHANCER
    if (has(" paramet") || has("eq")) {
      fx.masterEq?.setLowGain(1.0);
      fx.masterEq?.setMidGain(0.6);
      fx.masterEq?.setHighGain(1.4);
    }

    // A023 Old VOX Legend — combo-organ chain: subtle tube warmth, spinning
    // vibrato (fast deep chorus), tight room, presence EQ. Tames the raw
    // square-wave buzz and adds the classic organ motion.
    if (prog.id === "A023") {
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.16);
      fx.tube?.setMix(0.22);
      fx.chorus?.setBypass(false);
      fx.chorus?.setRate(1.1);
      fx.chorus?.setDepth(0.9);
      fx.chorus?.setMix(0.35);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.14);
      fx.reverb?.setDecay(1.1);
      fx.masterEq?.setMidGain(1.2);
      fx.masterEq?.setHighGain(-0.5);
    }

    } finally {
      if (typeof fx.endProgramFxUpdate === "function") {
        fx.endProgramFxUpdate();
      } else {
        fx._bootstrapping = false;
        fx._updateChainRouting();
      }
    }

    this.syncFxPowerButtons();
  }

  syncFxPowerButtons() {
    const fx = audioCore.fxRack;
    if (!fx) return;
    const fxDevMap = {
      compressor: "compressor",
      bitcrusher: "bitcrusher",
      stereoWidener: "stereo-widener",
      autopan: "autopan",
      chorus: "chorus",
      tube: "tube",
      phaser: "phaser",
      flanger: "flanger",
      rotary: "rotary",
      tremolo: "tremolo",
      slapback: "slapback",
      dubEcho: "dub-echo",
      delay: "delay",
      springReverb: "spring-reverb",
      shimmerReverb: "shimmer-reverb",
      gatedReverb: "gated-reverb",
      reverb: "reverb",
      tapeSat: "tape-sat",
      autoWah: "auto-wah",
      talkbox: "talkbox",
      vinylLoFi: "vinyl-lofi",
    };
    Object.entries(fxDevMap).forEach(([fxKey, devDomName]) => {
      const unit = fx[fxKey];
      const isEn = unit && !!unit.enabled;
      document.querySelectorAll(`.dev-power-btn[data-dev="${devDomName}"]`).forEach(btn => {
        btn.classList.toggle("active", isEn);
        btn.innerText = isEn ? "ON" : "OFF";
      });
      document.querySelectorAll(`.slot-toggle[data-fx="${devDomName}"]`).forEach(btn => {
        btn.classList.toggle("active", isEn);
        btn.innerText = isEn ? "ON" : "OFF";
      });
    });
  }

  bindIfxMfxControls() {
    if (!this.container) return;
    const fx = audioCore.fxRack;
    if (!fx) return;

    this.container.querySelectorAll(".slot-toggle[data-fx]").forEach(btn => {
      const toggleFn = (e) => {
        if (e && e.cancelable && e.type === "touchstart") e.preventDefault();
        if (e) e.stopPropagation();
        
        const fxKey = btn.getAttribute("data-fx");
        const isNowActive = btn.classList.toggle("active");
        btn.innerText = isNowActive ? "ON" : "OFF";
        const bypassed = !isNowActive;

        const effectObj = fxKey === "stereo-widener"
          ? fx.stereoWidener
          : fxKey === "spring-reverb"
          ? fx.springReverb
          : fxKey === "gated-reverb"
          ? fx.gatedReverb
          : fxKey === "shimmer-reverb"
          ? fx.shimmerReverb
          : fxKey === "dub-echo"
          ? fx.dubEcho
          : fxKey === "auto-wah"
          ? fx.autoWah
          : fxKey === "vinyl-lofi"
          ? fx.vinylLoFi
          : fxKey === "tape-sat"
          ? fx.tapeSat
          : fx[fxKey];

        if (effectObj && typeof effectObj.setBypass === "function") {
          effectObj.setBypass(bypassed);
        }

        notifyLiveFxEdit({ immediate: true });
        if (rustBridge.enabled) {
          rustBridge.queueFxSync(fx);
        }
        this.syncFxPowerButtons();
        const card = btn.closest(".ifx-slot-card, .mfx-slot-card");
        if (card) card.classList.toggle("is-on", !bypassed);
      };
      
      btn.addEventListener("click", toggleFn);
      btn.addEventListener("touchstart", toggleFn, { passive: false });
    });

    this.container.querySelectorAll(".fx-slider[data-fx-param]").forEach(slider => {
      slider.addEventListener("input", e => {
        const param = slider.getAttribute("data-fx-param");
        const val = parseFloat(e.target.value);
        this.dispatchFxParam(param, val);
        notifyLiveFxEdit({ immediate: false });
        const valEl = slider.parentElement?.querySelector(`[data-fx-val="${param}"]`);
        if (valEl) valEl.textContent = this.formatFxParamValue(param, val);
      });
      slider.addEventListener("change", () => {
        notifyLiveFxEdit({ immediate: true });
      });
    });

    const rotaryBtn = document.getElementById("triton-rotary-speed");
    if (rotaryBtn) {
      const toggleRotary = (e) => {
        if (e && e.cancelable && e.type === "touchstart") e.preventDefault();
        if (fx.rotary) {
          fx.rotary.toggleSpeed();
          rotaryBtn.innerText = fx.rotary.speedMode === "fast" ? "FAST (TREMOLO)" : "SLOW (CHORALE)";
          notifyLiveFxEdit({ immediate: true });
          if (rustBridge.enabled) {
            rustBridge.queueFxSync(fx);
          }
        }
      };
      rotaryBtn.addEventListener("click", toggleRotary);
      rotaryBtn.addEventListener("touchstart", toggleRotary, { passive: false });
    }
  }

  dispatchFxParam(param, val) {
    const fx = audioCore.fxRack;
    if (!fx) return;
    switch (param) {
      case "comp-thresh": fx.compressor?.setThreshold(val); break;
      case "comp-ratio": fx.compressor?.setRatio(val); break;
      case "comp-makeup": fx.compressor?.setMakeup(val); break;
      case "comp-mix": fx.compressor?.setMix(val); break;
      case "crush-bits": fx.bitcrusher?.setBits(val); break;
      case "crush-downsample": fx.bitcrusher?.setDownsample(val); break;
      case "crush-mix": fx.bitcrusher?.setMix(val); break;
      case "widener-width": fx.stereoWidener?.setWidth(val); break;
      case "widener-haas": fx.stereoWidener?.setHaasDelay(val); break;
      case "widener-mix": fx.stereoWidener?.setMix(val); break;
      case "autopan-rate": fx.autopan?.setRate(val); break;
      case "autopan-depth": fx.autopan?.setDepth(val); break;
      case "autopan-mix": fx.autopan?.setMix(val); break;
      case "chorus-mix": fx.chorus?.setMix(val); break;
      case "chorus-rate": fx.chorus?.setRate(val); break;
      case "tube-drive": fx.tube?.setDrive(val); break;
      case "tube-tone": fx.tube?.setTone(val); break;
      case "phaser-rate": fx.phaser?.setRate(val); break;
      case "phaser-mix": fx.phaser?.setMix(val); break;
      case "flanger-rate": fx.flanger?.setRate(val); break;
      case "flanger-mix": fx.flanger?.setMix(val); break;
      case "rotary-mix": fx.rotary?.setMix(val); break;
      case "tremolo-rate": fx.tremolo?.setRate(val); break;
      case "tremolo-depth": fx.tremolo?.setDepth(val); break;
      case "delay-mix": fx.delay?.setMix(val); break;
      case "delay-feedback": fx.delay?.setFeedback(val); break;
      case "delay-division": fx.delay?.setDivision(val); break;
      case "reverb-mix": fx.reverb?.setMix(val); break;
      case "reverb-decay": fx.reverb?.setDecay(val); break;
      case "reverb-size": fx.reverb?.setRoomSize(val); break;
      case "flanger-feedback": fx.flanger?.setFeedback(val); break;
      case "tremolo-mix": fx.tremolo?.setMix(val); break;
      case "eq-low": fx.masterEq?.setLowGain(val); break;
      case "eq-mid": fx.masterEq?.setMidGain(val); break;
      case "eq-high": fx.masterEq?.setHighGain(val); break;
    }
  }

  _loadEasyEditMap() {
    try {
      if (typeof localStorage === "undefined") return {};
      const raw = localStorage.getItem(EASY_EDIT_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch (_e) {
      return {};
    }
  }

  _saveEasyEditForProg(prog, immediate = false) {
    const id = prog?.id;
    if (!id || typeof localStorage === "undefined") return;
    const writeNow = () => {
      this._easyEditSaveTimer = null;
      try {
        const map = this._loadEasyEditMap();
        const entry = {};
        for (const field of EASY_EDIT_FIELDS) {
          const val = Number(prog[field]);
          if (Number.isFinite(val)) entry[field] = val;
        }
        delete map[id];
        map[id] = entry;
        const keys = Object.keys(map);
        if (keys.length > 64) {
          for (const oldKey of keys.slice(0, keys.length - 64)) {
            delete map[oldKey];
          }
        }
        localStorage.setItem(EASY_EDIT_STORAGE_KEY, JSON.stringify(map));
      } catch (_e) {}
    };
    if (this._easyEditSaveTimer) {
      clearTimeout(this._easyEditSaveTimer);
      this._easyEditSaveTimer = null;
    }
    if (immediate) {
      writeNow();
    } else {
      this._easyEditSaveTimer = setTimeout(writeNow, 120);
    }
  }

  _restoreEasyEditForProg(prog) {
    const id = prog?.id;
    if (!id) return;
    const map = this._loadEasyEditMap();
    const saved = map[id];
    if (!saved || typeof saved !== "object") return;
    for (const field of EASY_EDIT_FIELDS) {
      const val = Number(saved[field]);
      if (!Number.isFinite(val)) continue;
      prog[field] = val;
      if (multiLayerEngine.activeTritonVaProg?.id === id) {
        multiLayerEngine.activeTritonVaProg[field] = val;
      }
      if (synthEngine.activePatch) {
        if (field === "cutoff") synthEngine.activePatch.filterCutoff = val;
        else if (field === "Q") synthEngine.activePatch.filterQ = val;
        else synthEngine.activePatch[field] = val;
      }
    }
  }

  bindEasyEditControls() {
    const fmtFreq = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
    const fmtTime = (v) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);

    const applyCutoff = (val) => {
      if (this.activeProg) this.activeProg.cutoff = val;
      if (multiLayerEngine.activeTritonVaProg) multiLayerEngine.activeTritonVaProg.cutoff = val;
      if (synthEngine.activePatch) synthEngine.activePatch.filterCutoff = val;
      const el = document.getElementById("easy-cutoff-val");
      if (el) el.textContent = fmtFreq(val);
    };
    const applyReso = (val) => {
      if (this.activeProg) this.activeProg.Q = val;
      if (multiLayerEngine.activeTritonVaProg) multiLayerEngine.activeTritonVaProg.Q = val;
      if (synthEngine.activePatch) synthEngine.activePatch.filterQ = val;
      const el = document.getElementById("easy-reso-val");
      if (el) el.textContent = `Q ${val.toFixed(1)}`;
    };
    const applyAttack = (val) => {
      if (this.activeProg) this.activeProg.attack = val;
      if (multiLayerEngine.activeTritonVaProg) multiLayerEngine.activeTritonVaProg.attack = val;
      if (synthEngine.activePatch) synthEngine.activePatch.attack = val;
      const el = document.getElementById("easy-attack-val");
      if (el) el.textContent = fmtTime(val);
    };
    const fmtPct = (v) => `${Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 100)}%`;
    const updateAdsrSvg = () => {
      const svg = document.getElementById("easy-adsr-svg");
      if (!svg) return;
      const isLight =
        typeof document !== "undefined" &&
        document.documentElement?.getAttribute("data-theme") === "light";
      svg.innerHTML = renderAdsrCurveSvg({
        attack: this.activeProg?.attack ?? 0.002,
        decay: this.activeProg?.decay ?? 0.65,
        sustain: this.activeProg?.sustain ?? 0.72,
        release: this.activeProg?.release ?? 0.35,
        isLight,
      });
    };
    const applyDecay = (val) => {
      if (this.activeProg) this.activeProg.decay = val;
      if (multiLayerEngine.activeTritonVaProg) multiLayerEngine.activeTritonVaProg.decay = val;
      if (synthEngine.activePatch) synthEngine.activePatch.decay = val;
      const el = document.getElementById("easy-decay-val");
      if (el) el.textContent = fmtTime(val);
      updateAdsrSvg();
      if (rustBridge.enabled) rustBridge.queuePatchSync?.(multiLayerEngine);
    };
    const applySustain = (val) => {
      if (this.activeProg) this.activeProg.sustain = val;
      if (multiLayerEngine.activeTritonVaProg) multiLayerEngine.activeTritonVaProg.sustain = val;
      if (synthEngine.activePatch) synthEngine.activePatch.sustain = val;
      const el = document.getElementById("easy-sustain-val");
      if (el) el.textContent = fmtPct(val);
      updateAdsrSvg();
      if (rustBridge.enabled) rustBridge.queuePatchSync?.(multiLayerEngine);
    };
    const applyRelease = (val) => {
      if (this.activeProg) this.activeProg.release = val;
      if (multiLayerEngine.activeTritonVaProg) multiLayerEngine.activeTritonVaProg.release = val;
      if (synthEngine.activePatch) synthEngine.activePatch.release = val;
      const el = document.getElementById("easy-release-val");
      if (el) el.textContent = fmtTime(val);
      updateAdsrSvg();
    };

    const cutoff = document.getElementById("easy-cutoff-slider");
    cutoff?.addEventListener("input", e => {
      applyCutoff(parseFloat(e.target.value));
      this._saveEasyEditForProg(this.activeProg);
    });
    cutoff?.addEventListener("change", () => this._saveEasyEditForProg(this.activeProg, true));

    const reso = document.getElementById("easy-reso-slider");
    reso?.addEventListener("input", e => {
      applyReso(parseFloat(e.target.value));
      this._saveEasyEditForProg(this.activeProg);
    });
    reso?.addEventListener("change", () => this._saveEasyEditForProg(this.activeProg, true));

    const attack = document.getElementById("easy-attack-slider");
    attack?.addEventListener("input", e => {
      applyAttack(parseFloat(e.target.value));
      updateAdsrSvg();
      this._saveEasyEditForProg(this.activeProg);
    });
    attack?.addEventListener("change", () => this._saveEasyEditForProg(this.activeProg, true));

    const decay = document.getElementById("easy-decay-slider");
    decay?.addEventListener("input", e => {
      applyDecay(parseFloat(e.target.value));
      this._saveEasyEditForProg(this.activeProg);
    });
    decay?.addEventListener("change", () => this._saveEasyEditForProg(this.activeProg, true));

    const sustain = document.getElementById("easy-sustain-slider");
    sustain?.addEventListener("input", e => {
      applySustain(parseFloat(e.target.value));
      this._saveEasyEditForProg(this.activeProg);
    });
    sustain?.addEventListener("change", () => this._saveEasyEditForProg(this.activeProg, true));

    const release = document.getElementById("easy-release-slider");
    release?.addEventListener("input", e => {
      applyRelease(parseFloat(e.target.value));
      this._saveEasyEditForProg(this.activeProg);
    });
    release?.addEventListener("change", () => this._saveEasyEditForProg(this.activeProg, true));

    this.container.querySelectorAll("[data-easy-reset]").forEach(btn => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-easy-reset");
        if (key === "cutoff" && cutoff) {
          cutoff.value = "6000";
          applyCutoff(6000);
        } else if (key === "reso" && reso) {
          reso.value = "1.2";
          applyReso(1.2);
        } else if (key === "attack" && attack) {
          attack.value = "0.002";
          applyAttack(0.002);
          updateAdsrSvg();
        } else if (key === "decay" && decay) {
          decay.value = "0.65";
          applyDecay(0.65);
        } else if (key === "sustain" && sustain) {
          sustain.value = "0.72";
          applySustain(0.72);
        } else if (key === "release" && release) {
          release.value = "0.35";
          applyRelease(0.35);
        }
        this._saveEasyEditForProg(this.activeProg, true);
      });
    });
  }

  bindArpControls() {
    const labelToPatKey = {
      UP: "up",
      DOWN: "down",
      "UP/DOWN": "up_down",
      RANDOM: "random",
      "CHORD STRUM": "chord_strum",
      "GOSPEL ROLL": "gospel_roll",
    };
    const labelToRateKey = {
      "1/16 (Default)": "1/16",
      "1/16": "1/16",
      "1/8": "1/8",
      "1/8T": "1/8T",
      "1/4": "1/4",
    };
    const patSel = document.getElementById("arp-pat-sel");
    patSel?.addEventListener("change", e => {
      const val = e.target.value;
      if (this.activeProg) this.activeProg.arpPattern = val;
      multiLayerEngine.arpPattern = val;
      arpeggiator.setPattern(labelToPatKey[val] || "up");
      const el = document.getElementById("arp-pat-val");
      if (el) el.textContent = val;
    });

    const resSel = document.getElementById("arp-res-sel");
    resSel?.addEventListener("change", e => {
      const val = e.target.value;
      if (this.activeProg) this.activeProg.arpResolution = val;
      multiLayerEngine.arpResolution = val;
      arpeggiator.setRate(labelToRateKey[val] || "1/8");
      const el = document.getElementById("arp-res-val");
      if (el) el.textContent = val.split(" ")[0];
    });

    this._arpRailStateUnsub?.();
    this._arpRailStateUnsub = arpeggiator.addStateChangeListener(() => {
      this._startArpRailTimer();
    });
    arpeggiator.onStepCallback = (stepIndex, sequenceLength) => {
      this._paintArpRail(stepIndex, sequenceLength);
    };
    this._startArpRailTimer();
  }

  _paintArpRail(stepIndex, sequenceLength) {
    const rail = document.getElementById("arp-step-rail");
    if (!rail) return;
    const len = Math.max(1, Number(sequenceLength) || 1);
    const step = Math.max(0, Number(stepIndex) || 0) % len;
    const visualStep = Math.floor((step / len) * 16) % 16;
    rail.style.setProperty("--arp-step", String(visualStep));
    rail.querySelectorAll(".arp-step").forEach((el, i) => {
      el.classList.toggle("active", i === visualStep);
    });
  }

  _startArpRailTimer() {
    if (this._arpRailTimer) {
      clearInterval(this._arpRailTimer);
      this._arpRailTimer = null;
    }
    if (!arpeggiator.enabled || !arpeggiator.isNativeDelegated()) return;
    const secondsPerBeat = 60 / arpeggiator.bpm;
    const stepSeconds = secondsPerBeat * (ARP_RATES[arpeggiator.rate] || 0.5);
    this._arpRailStep = 0;
    this._arpRailTimer = setInterval(() => {
      this._paintArpRail(this._arpRailStep, 16);
      this._arpRailStep = (this._arpRailStep + 1) % 16;
    }, Math.max(70, stepSeconds * 1000));
  }

  bindRealtimeKnobs() {
    const knobs = this.container.querySelectorAll(".triton-silver-knob");
    const defaultVals = {
      cutoff: 0.5,
      resonance: 0.12,
      "eg-int": 0.05,
      "fx-depth": 0.5,
    };

    const readInitialNorm = (param) => {
      if (param === "cutoff" && synthEngine.activePatch?.filterCutoff != null) {
        return Math.max(0, Math.min(1, (synthEngine.activePatch.filterCutoff - 800) / 12000));
      }
      if (param === "resonance" && synthEngine.activePatch?.filterQ != null) {
        return Math.max(0, Math.min(1, (synthEngine.activePatch.filterQ - 0.5) / 6));
      }
      if (param === "eg-int" && synthEngine.activePatch?.attack != null) {
        return Math.max(0, Math.min(1, (synthEngine.activePatch.attack - 0.001) / 0.4));
      }
      if (param === "fx-depth" && audioCore.fxRack?.chorus?.mix != null) {
        return Math.max(0, Math.min(1, Number(audioCore.fxRack.chorus.mix)));
      }
      return defaultVals[param] ?? 0.5;
    };

    knobs.forEach(knob => {
      const param = knob.getAttribute("data-knob") || "";
      const notch = knob.querySelector(".knob-notch");
      let val = readInitialNorm(param);
      let isDragging = false;
      let startY = 0;
      let startVal = val;
      let activePointerId = null;

      knob.setAttribute("role", "slider");
      knob.setAttribute("tabindex", "0");
      knob.setAttribute("aria-valuemin", "0");
      knob.setAttribute("aria-valuemax", "100");
      knob.setAttribute("aria-label", knob.parentElement?.querySelector(".rt-label")?.textContent?.trim() || param);

      const applyVal = (nextVal, emit = true) => {
        val = Math.max(0, Math.min(1, nextVal));
        const deg = -140 + val * 280;
        if (notch) notch.style.transform = `rotate(${deg}deg)`;
        knob.setAttribute("aria-valuenow", String(Math.round(val * 100)));
        knob.setAttribute("data-val", val.toFixed(3));
        knob.title = `${param.toUpperCase()}: ${Math.round(val * 100)}% (drag up/down, double-tap to reset)`;
        if (!emit) return;

        // Modulate synth / FX live
        if (param === "cutoff" && synthEngine.activePatch) {
          synthEngine.activePatch.filterCutoff = 800 + val * 12000;
        } else if (param === "resonance" && synthEngine.activePatch) {
          synthEngine.activePatch.filterQ = 0.5 + val * 6;
        } else if (param === "eg-int" && synthEngine.activePatch) {
          synthEngine.activePatch.attack = 0.001 + val * 0.4;
        } else if (param === "fx-depth" && audioCore.fxRack) {
          audioCore.fxRack.chorus?.setMix(val);
          audioCore.fxRack.autopan?.setMix(val);
          audioCore.fxRack.reverb?.setMix(val * 0.7);
        }
      };

      applyVal(val, false);

      const endDrag = () => {
        if (!isDragging) return;
        isDragging = false;
        knob.classList.remove("is-dragging");
        if (activePointerId !== null) {
          try { knob.releasePointerCapture(activePointerId); } catch (_) {}
          activePointerId = null;
        }
        document.body.classList.remove("sg-knob-dragging");
      };

      knob.addEventListener("pointerdown", e => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        e.preventDefault();
        e.stopPropagation();
        isDragging = true;
        activePointerId = e.pointerId;
        startY = e.clientY;
        startVal = val;
        knob.classList.add("is-dragging");
        document.body.classList.add("sg-knob-dragging");
        try { knob.setPointerCapture(e.pointerId); } catch (_) {}
      });

      knob.addEventListener("pointermove", e => {
        if (!isDragging || (activePointerId !== null && e.pointerId !== activePointerId)) return;
        e.preventDefault();
        const travelPx = e.shiftKey ? 400 : 140;
        const deltaY = startY - e.clientY;
        applyVal(startVal + deltaY / travelPx, true);
      });

      knob.addEventListener("pointerup", endDrag);
      knob.addEventListener("pointercancel", endDrag);

      knob.addEventListener("dblclick", e => {
        e.preventDefault();
        applyVal(defaultVals[param] ?? 0.5, true);
      });

      knob.addEventListener("wheel", e => {
        e.preventDefault();
        const step = e.shiftKey ? 0.01 : 0.04;
        applyVal(val + (e.deltaY < 0 ? step : -step), true);
      }, { passive: false });

      knob.addEventListener("keydown", e => {
        const step = e.shiftKey ? 0.01 : 0.05;
        if (e.key === "ArrowUp" || e.key === "ArrowRight") {
          e.preventDefault();
          applyVal(val + step, true);
        } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
          e.preventDefault();
          applyVal(val - step, true);
        } else if (e.key === "Home") {
          e.preventDefault();
          applyVal(0, true);
        } else if (e.key === "End") {
          e.preventDefault();
          applyVal(1, true);
        }
      });
    });
  }

  getAllSearchablePatches() {
    const bankOrder = [...CANONICAL_SOLO_BANK_IDS, "COMBI"];
    const items = [];
    for (const bankId of bankOrder) {
      if (bankId === "COMBI") {
        Object.values(COMBI_PRESETS).forEach((c, i) => {
          items.push({
            id: c.id,
            name: c.name,
            category: c.category || "Combi",
            bankId: "COMBI",
            bankLabel: "COMBI",
            num: String(i + 1).padStart(3, "0"),
            instrumentCategory: "layered",
          });
        });
        continue;
      }
      const bank = TRITON_BANKS[bankId];
      if (!bank?.programs) continue;
      const bankLabel = bankId.replace("_", " ");
      for (const p of bank.programs) {
        const inst = p.resolved_inst || p.resolvedInst || p.instId || p.inst || "";
        items.push({
          id: p.id,
          name: p.name,
          category: p.category || bank.category || "",
          bankId,
          bankLabel,
          num: p.num || "",
          inst,
          instrumentCategory: classifyPatchInstrument({
            ...p,
            bankId,
            inst,
          }),
        });
      }
    }
    return items;
  }

  filterSearchPatches(patches, query = "", categoryKey = "all") {
    const q = String(query || "").trim().toLowerCase();
    const terms = expandPatchSearchTerms(q);
    const cat = normalizeInstrumentCategoryKey(categoryKey);
    const useCategory = cat !== "all" && isValidInstrumentCategory(cat);
    return patches.filter((p) => {
      if (useCategory) {
        const patchCat = p.instrumentCategory || classifyPatchInstrument(p);
        if (patchCat !== cat) return false;
      }
      if (!q) return true;
      const coreHaystack = `${p.name || ""} ${p.category || ""} ${p.bankLabel || ""}`.toLowerCase();
      const aliasHaystack = terms.length > 1 ? ` ${p.instrumentCategory || ""}`.toLowerCase() : "";
      const haystack = `${coreHaystack}${aliasHaystack}`;
      return terms.some((term) => haystack.includes(term));
    });
  }

  openSearchSheet() {
    if (typeof document === "undefined") return;
    let overlay = document.getElementById("triton-search-sheet");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "triton-search-sheet";
      overlay.className = "triton-search-sheet-backdrop";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Search patches");
      document.body.appendChild(overlay);
    }

    const categories = [
      { id: "all", label: "All" },
      ...INSTRUMENT_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
    ];

    // Always open fresh with clean search text & All category, decoupled from the main patch grid
    let sheetQuery = "";
    let sheetCategory = "all";
    this.searchQuery = "";
    this._searchSheetCategory = "all";
    const allPatches = this.getAllSearchablePatches();

    overlay.innerHTML = `
      <div class="triton-search-sheet-panel" id="triton-search-sheet-panel">
        <div class="triton-search-sheet-titlebar">
          <div class="triton-search-sheet-heading">
            <span class="triton-search-sheet-badge-ico" aria-hidden="true">${sgIcon("search", 13)}</span>
            <span class="triton-search-sheet-title">PATCH FINDER</span>
            <span class="triton-search-sheet-subtitle">All Soundbanks, Combis &amp; User Patches</span>
          </div>
          <div class="triton-search-sheet-titlebar-right">
            <span class="triton-sheet-count" id="triton-sheet-count"></span>
            <button type="button" class="triton-sheet-close" id="triton-sheet-close" aria-label="Close patch search" title="Close (Esc)">${sgIcon("close", 14)}</button>
          </div>
        </div>
        <div class="triton-search-sheet-header">
          <div class="triton-search-sheet-input-wrap">
            <span class="search-ico" aria-hidden="true">${sgIcon("search", 14)}</span>
            <input type="text" inputmode="search" id="triton-sheet-input" class="triton-sheet-input" placeholder="Search all banks & combis…" value="" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" />
            <button type="button" class="triton-search-clear" id="triton-sheet-clear" aria-label="Clear search" title="Clear search">${sgIcon("close", 12)}</button>
          </div>
        </div>
        <div class="triton-sheet-cats" role="tablist" aria-label="Patch categories">
          ${categories
            .map(
              (c) => `
            <button type="button" class="triton-sheet-cat ${sheetCategory === c.id ? "active" : ""}" data-cat="${c.id}" aria-pressed="${sheetCategory === c.id ? "true" : "false"}">${escapeHtml(c.label)}</button>
          `,
            )
            .join("")}
        </div>
        <div id="triton-sheet-recents-mount" class="triton-sheet-recents-mount" hidden></div>
        <div class="triton-sheet-results" id="triton-sheet-results" role="listbox" aria-label="Matching patches"></div>
      </div>
    `;

    const openedAt = Date.now();
    overlay.style.pointerEvents = "";
    overlay.classList.add("open");

    const panel = document.getElementById("triton-search-sheet-panel");
    const input = document.getElementById("triton-sheet-input");
    const clearBtn = document.getElementById("triton-sheet-clear");
    const closeBtn = document.getElementById("triton-sheet-close");
    const countEl = document.getElementById("triton-sheet-count");
    const recentsMount = document.getElementById("triton-sheet-recents-mount");
    const resultsEl = document.getElementById("triton-sheet-results");

    animateDrawerIn(overlay, panel);

    const syncViewportHeight = () => {
      if (!panel) return;
      const vh = window.visualViewport?.height || window.innerHeight || 600;
      panel.style.maxHeight = `${Math.max(180, Math.floor(vh - 16))}px`;
    };
    syncViewportHeight();

    let isClosing = false;
    const closeSheet = () => {
      if (isClosing) return;
      isClosing = true;
      sheetQuery = "";
      sheetCategory = "all";
      this.searchQuery = "";
      this._searchSheetCategory = "all";
      if (input) input.value = "";
      clearBtn?.classList.remove("visible");
      input?.blur();
      if (this._searchSheetCleanup) {
        this._searchSheetCleanup();
        this._searchSheetCleanup = null;
      }
      animateDrawerOut(overlay, panel, () => {
        overlay.style.pointerEvents = "";
        overlay.classList.remove("open");
      });
    };

    const pickPatch = (progId) => {
      if (!progId) return;
      this.selectProgramById(progId);
      this._syncProgramGrid(this.getGridPrograms());
      closeSheet();
    };

    const renderResults = (animateDir = null) => {
      const filtered = this.filterSearchPatches(
        allPatches,
        sheetQuery,
        sheetCategory,
      );
      if (countEl) {
        countEl.textContent = `${filtered.length} patch${filtered.length === 1 ? "" : "es"}`;
      }
      if (!resultsEl) return;
      if (!filtered.length) {
        resultsEl.innerHTML = `<div class="triton-sheet-empty">
          <span class="triton-sheet-empty-ico" aria-hidden="true">${sgIcon("search", 22)}</span>
          <div class="triton-sheet-empty-title">No matching patches</div>
          <div class="triton-sheet-empty-sub">Try another keyword or tap All to browse every soundbank.</div>
        </div>`;
        return;
      }
      const activeId = this.activeProg?.id;
      if (recentsMount) {
        const recents =
          !sheetQuery.trim() && sheetCategory === "all"
            ? this._loadRecentProgs()
            : [];
        const showShelves = !sheetQuery.trim() && sheetCategory === "all";
        const favorites = showShelves
          ? Array.from(this._loadFavorites()).slice(0, 8).map((id) => allPatches.find((p) => p.id === id)).filter(Boolean)
          : [];
        let counts = {};
        try { counts = JSON.parse(localStorage.getItem("soundgig_patch_use_counts_v1") || "{}"); } catch {}
        const mostUsed = showShelves ? allPatches
          .filter((p) => Number(counts[p.id]) > 0)
          .sort((a, b) => Number(counts[b.id]) - Number(counts[a.id]))
          .slice(0, 8) : [];
        const renderShelf = (label, items) => items.length ? `<div class="triton-sheet-recents" aria-label="${label} sounds">
          <span class="triton-sheet-recents-label">${label}</span>
          <div class="triton-sheet-recents-scroll">
            ${items.map((p) => `<button type="button" class="triton-sheet-cat triton-sheet-recent-btn ${p.id === activeId ? "active" : ""}" data-prog-id="${escapeAttr(p.id)}">${escapeHtml(p.name)}</button>`).join("")}
          </div>
        </div>` : "";
        if (recents.length || favorites.length || mostUsed.length) {
          recentsMount.innerHTML = `${renderShelf("RECENT", recents)}${renderShelf("FAVORITES", favorites)}${renderShelf("MOST USED", mostUsed)}`;
          recentsMount.hidden = false;
        } else {
          recentsMount.innerHTML = "";
          recentsMount.hidden = true;
        }
      }
      resultsEl.innerHTML = filtered
          .map((p) => {
            const tone = getPatchTone(`${p.category || ""} ${p.bankLabel || ""} ${p.name || ""}`);
            const isActive = p.id === activeId;
            return `
          <button type="button" class="triton-sheet-item ${isActive ? "active" : ""}" data-cat-tone="${tone}" data-prog-id="${escapeAttr(p.id)}" role="option" aria-selected="${isActive ? "true" : "false"}">
            <span class="triton-sheet-item-ico" aria-hidden="true">${sgIcon(getPatchToneIcon(tone), 13)}</span>
            <span class="triton-sheet-item-body">
              <span class="triton-sheet-name">${highlightMatchHtml(p.name, sheetQuery)}</span>
              <span class="triton-sheet-meta">
                <span class="triton-sheet-bank">${escapeHtml(p.bankLabel)}</span>
                <span class="triton-sheet-cat-tag">${escapeHtml(p.category)}</span>
              </span>
            </span>
            ${isActive ? `<span class="sg-active-dot" aria-hidden="true"></span>` : ""}
          </button>
        `;
          })
          .join("");
      if (animateDir === "open") {
        animateGridRipple(resultsEl, ".triton-sheet-item", 20);
      } else if (typeof animateDir === "number") {
        animateGridDirectionalSweep(resultsEl, animateDir, ".triton-sheet-item", 24);
      }
    };

    renderResults("open");

    input?.addEventListener("input", (e) => {
      sheetQuery = e.target.value;
      clearBtn?.classList.toggle("visible", !!sheetQuery.trim());
      renderResults();
    });

    input?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const first = resultsEl?.querySelector(".triton-sheet-item");
        if (first) pickPatch(first.getAttribute("data-prog-id"));
      }
    });

    clearBtn?.addEventListener("click", () => {
      sheetQuery = "";
      if (input) {
        input.value = "";
        input.focus();
      }
      clearBtn.classList.remove("visible");
      renderResults();
    });

    closeBtn?.addEventListener("click", closeSheet);

    const catButtons = Array.from(overlay.querySelectorAll(".triton-sheet-cats .triton-sheet-cat"));
    catButtons.forEach((btn, idx) => {
      btn.addEventListener("click", () => {
        const prevIdx = catButtons.findIndex((b) => b.classList.contains("active"));
        const dir = idx >= prevIdx ? 1 : -1;
        sheetCategory = btn.getAttribute("data-cat") || "all";
        this._searchSheetCategory = sheetCategory;
        catButtons.forEach((b) => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-pressed", active ? "true" : "false");
        });
        // Dismiss soft keyboard on touch when tapping a category chip so results get full height
        if (window.matchMedia?.("(pointer: coarse)")?.matches) {
          input?.blur();
        }
        renderResults(dir);
      });
    });

    recentsMount?.addEventListener("click", (e) => {
      const btn = e.target.closest?.(".triton-sheet-recent-btn");
      if (btn) pickPatch(btn.getAttribute("data-prog-id"));
    });

    resultsEl?.addEventListener("click", (e) => {
      const item = e.target.closest?.(".triton-sheet-item");
      if (item) pickPatch(item.getAttribute("data-prog-id"));
    });

    const onBackdropClick = (e) => {
      if (Date.now() - openedAt < 260) return;
      if (e.target === overlay) closeSheet();
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
      }
    };
    overlay.addEventListener("click", onBackdropClick);
    window.addEventListener("keydown", onKeyDown);
    window.visualViewport?.addEventListener("resize", syncViewportHeight);

    this._searchSheetCleanup = () => {
      overlay.removeEventListener("click", onBackdropClick);
      window.removeEventListener("keydown", onKeyDown);
      window.visualViewport?.removeEventListener("resize", syncViewportHeight);
    };

    // Focus input only on non-touch desktop so Android tablets never auto-pop the soft keyboard
    if (shouldAutoFocusSearchInput()) {
      requestAnimationFrame(() => input?.focus());
    }
  }

  bindSearch() {
    const trigger = document.getElementById("triton-search-trigger");
    trigger?.addEventListener("click", () => {
      this.openSearchSheet();
    });
  }

  applyM1Program(prog) {
    const fx = audioCore.fxRack;
    const mType = prog.m1Type || "";

    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (e) {}

    // Batch full FX reset so no prior patch FX can bleed into M1 programs
    if (fx && typeof fx.beginProgramFxUpdate === "function") {
      fx.beginProgramFxUpdate();
    }
    try {
    // Reset all FX to clean baseline first to prevent unwanted bleed
    if (fx) {
      fx.tube.setBypass(true);
      fx.autopan.setBypass(true);
      fx.chorus.setBypass(true);
      fx.phaser.setBypass(true);
      fx.flanger.setBypass(true);
      fx.rotary.setBypass(true);
      fx.tremolo.setBypass(true);
      fx.delay.setBypass(true);
      fx.reverb.setBypass(false);
      fx.masterEq.setLowGain(0);
      fx.masterEq.setMidGain(0);
      fx.masterEq.setHighGain(0);
      // Deterministic compressor state — stale makeup/threshold/ratio leaking
      // between presets was inflating preset loudness inconsistently.
      fx.compressor.setMakeup(3.0);
      fx.compressor.setThreshold(-24);
      fx.compressor.setRatio(4);
      fx.compressor.setAttack(0.015);
      fx.compressor.setRelease(0.2);
      fx.compressor.setMix(0.85);
    }

    if (mType === "ooh_ahh" || mType === "choir") {
      // ★ 03 Ooh-Ahh: Queen "I'm Going Slightly Mad" / Korg M1 Signature Vocal Choir
      // Genuine PCM human choir + dual "Ooh"-to-"Ahh" formant morph + M1 Stereo Chorus + Cathedral Hall
      multiLayerEngine.setSingleInstrument("choir_aahs");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.45);
        fx.chorus.setRate(0.95);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.35);
        fx.reverb.setDecay(3.2);
        fx.reverb.setRoomSize(0.85);
        fx.masterEq.setLowGain(1.0);
        fx.masterEq.setMidGain(1.5);
        fx.masterEq.setHighGain(3.2);
      }
    } else if (mType === "universe") {
      // ★ 00 Universe: Ethereal composite texture (Vocal Choir + Warm Strings + Crystal Bell Chimes)
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.activeCombi = null;
      multiLayerEngine.isSynthMode = false;
      multiLayerEngine.layers = [
        { id: 0, name: "M1 Ooh-Ahh Vocal Choir", inst: "choir_aahs", fx: "chorus_lush", gain: 0.75, pan: -0.05, oct: 0, minVel: 1, maxVel: 127, enabled: true },
        { id: 1, name: "Triton Warm Strings", inst: "string_ensemble_1", fx: "reverb_hall", gain: 0.65, pan: 0.05, oct: 0, minVel: 1, maxVel: 127, enabled: true },
        { id: 2, name: "Celestial Bell Shimmer", inst: "electric_piano_1", fx: "clean", gain: 0.45, pan: 0.10, oct: 1, minVel: 30, maxVel: 127, enabled: true },
        { id: 3, name: "Crystal Space Chime", inst: "vibraphone", fx: "reverb_hall", gain: 0.35, pan: -0.10, oct: 1, minVel: 50, maxVel: 127, enabled: true },
      ];
      multiLayerEngine.init();
      multiLayerEngine.syncLayerFx();
      multiLayerEngine.notifyLayerChange();
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.38);
        fx.reverb.setDecay(3.6);
        fx.reverb.setRoomSize(0.90);
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.40);
        fx.chorus.setRate(0.80);
      }
    } else if (mType === "piano16") {
      // ★ 01 Piano 16': Madonna "Vogue" / Black Box 90s House Piano
      multiLayerEngine.setSingleInstrument("acoustic_grand_piano");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.42);
        fx.chorus.setRate(1.25);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.26);
        fx.reverb.setDecay(2.2);
        fx.masterEq.setLowGain(-1.0);
        fx.masterEq.setMidGain(3.5);
        fx.masterEq.setHighGain(3.8);
      }
    } else if (mType === "brass1") {
      // ★ 02 Brass 1: Punchy 80s/90s analog horn section
      multiLayerEngine.setSingleInstrument("korg_brass_section");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.28);
        fx.chorus.setRate(0.65);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.22);
        fx.reverb.setDecay(1.8);
        fx.masterEq.setLowGain(2.0);
        fx.masterEq.setMidGain(1.5);
      }
    } else if (mType === "guitar1") {
      // ★ 04 Guitar 1: Clean acoustic/electric 6-string finger pluck
      multiLayerEngine.setSingleInstrument("acoustic_guitar_steel");
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.20);
        fx.reverb.setDecay(1.6);
        fx.masterEq.setHighGain(2.0);
      }
    } else if (mType === "bottle_bell") {
      // ★ 05 Bottle Bell: Blowing over glass bottle chime
      multiLayerEngine.setSingleInstrument("vibraphone");
      if (fx) {
        fx.delay.setBypass(false);
        fx.delay.setMix(0.28);
        fx.delay.setDivision(0.375);
        fx.delay.setFeedback(0.35);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.30);
        fx.reverb.setDecay(3.0);
      }
    } else if (mType === "fretless") {
      // ★ 06 Fretless: Singing fretless bass with expressive chorus mwah
      multiLayerEngine.setSingleInstrument("sc55_fretless_bass");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.42);
        fx.chorus.setRate(1.1);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.18);
        fx.reverb.setDecay(1.4);
        fx.masterEq.setLowGain(3.5);
        fx.masterEq.setMidGain(2.2);
      }
    } else if (mType === "symphonic" || mType === "strings") {
      // ★ 07 Symphonic / 27 Strings: Full orchestral strings
      multiLayerEngine.setSingleInstrument("korg_string_ensemble_1");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.35);
        fx.chorus.setRate(0.75);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.30);
        fx.reverb.setDecay(2.8);
      }
    } else if (mType === "pan_flute") {
      // ★ 08 Pan Flute: Breathy Andean pan pipes with echo
      multiLayerEngine.setSingleInstrument("roland_u20_shakuhachi");
      if (fx) {
        fx.delay.setBypass(false);
        fx.delay.setMix(0.30);
        fx.delay.setDivision(0.375);
        fx.delay.setFeedback(0.32);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.28);
        fx.reverb.setDecay(2.6);
        fx.masterEq.setHighGain(2.5);
      }
    } else if (mType === "drums1") {
      // ★ 09 Drums #1: 16-bit gated drum kit
      multiLayerEngine.setSingleInstrument("bank_mth_power");
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.15);
        fx.reverb.setDecay(1.0);
      }
    } else if (mType === "epiano") {
      // ★ 11 E. Piano: Classic chorused bell tine EP
      multiLayerEngine.setSingleInstrument("electric_piano_2");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.48);
        fx.chorus.setRate(1.0);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.25);
        fx.reverb.setDecay(2.2);
      }
    } else if (mType === "trumpet") {
      // ★ 12 Trumpet: Brilliant solo lead trumpet
      multiLayerEngine.setSingleInstrument("trumpet");
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.22);
        fx.reverb.setDecay(1.8);
        fx.masterEq.setHighGain(2.2);
      }
    } else if (mType === "nimbus") {
      // ★ 13 Nimbus: Deep celestial cloud pad with shimmer
      multiLayerEngine.setSingleInstrument("roland_space_voice");
      if (fx) {
        fx.phaser.setBypass(false);
        fx.phaser.setMix(0.35);
        fx.phaser.setRate(0.30);
        fx.delay.setBypass(false);
        fx.delay.setMix(0.24);
        fx.delay.setDivision(0.375);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.35);
        fx.reverb.setDecay(3.5);
      }
    } else if (mType === "dist_guitar") {
      // ★ 14 Dist Guitar: Heavy 80s rock power chord distortion
      multiLayerEngine.setSingleInstrument("distortion_guitar");
      if (fx) {
        fx.tube.setBypass(false);
        fx.tube.setDrive(0.75);
        fx.tube.setMix(0.85);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.20);
        fx.reverb.setDecay(1.5);
      }
    } else if (mType === "vibes") {
      // ★ 15 Vibes: Acoustic vibraphone with tremolo rotor
      multiLayerEngine.setSingleInstrument("vibraphone");
      if (fx) {
        fx.tremolo.setBypass(false);
        fx.tremolo.setRate(4.5);
        fx.tremolo.setDepth(0.55);
        fx.tremolo.setMix(0.50);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.25);
        fx.reverb.setDecay(2.4);
      }
    } else if (mType === "pick_bass") {
      // ★ 16 Pick Bass: Punchy rock picked electric bass
      multiLayerEngine.setSingleInstrument("slap_bass_1");
      if (fx) {
        fx.tube.setBypass(false);
        fx.tube.setDrive(0.20);
        fx.tube.setMix(0.30);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.12);
        fx.reverb.setDecay(1.0);
        fx.masterEq.setLowGain(2.5);
      }
    } else if (mType === "flute") {
      // ★ 18 Flute: Organic acoustic concert flute
      multiLayerEngine.setSingleInstrument("flute");
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.25);
        fx.reverb.setDecay(2.2);
        fx.masterEq.setHighGain(2.0);
      }
    } else if (mType === "dream_pad") {
      // ★ 20 Dream Pad: Lush warm analog pad with slow chorus swell
      multiLayerEngine.setSingleInstrument("roland_sc55_warm_pad");
      if (fx) {
        fx.phaser.setBypass(false);
        fx.phaser.setRate(0.22);
        fx.phaser.setMix(0.40);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.35);
        fx.reverb.setDecay(3.5);
      }
    } else if (mType === "magic_piano") {
      // ★ 21 Magic Piano: Concert Grand + Crystal Bell Chime layer
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.isSynthMode = false;
      multiLayerEngine.layers = [
        { id: 0, name: "M1 Concert Grand", inst: "acoustic_grand_piano", fx: "clean", gain: 1.0, pan: 0, oct: 0, minVel: 1, maxVel: 127, enabled: true },
        { id: 1, name: "Magic Bell Chime", inst: "electric_piano_1", fx: "reverb_hall", gain: 0.65, pan: 0.05, oct: 1, minVel: 30, maxVel: 127, enabled: true },
        { id: 2, name: "Celestial Glass Shimmer", inst: "vibraphone", fx: "clean", gain: 0.40, pan: -0.05, oct: 1, minVel: 60, maxVel: 127, enabled: true },
        { id: 3, name: "Soft Warm Pad", inst: "string_ensemble_1", fx: "clean", gain: 0.35, pan: 0, oct: 0, minVel: 70, maxVel: 127, enabled: false },
      ];
      multiLayerEngine.init();
      multiLayerEngine.syncLayerFx();
      multiLayerEngine.notifyLayerChange();
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.35);
        fx.chorus.setRate(1.1);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.30);
        fx.reverb.setDecay(2.8);
      }
    } else if (mType === "string12") {
      // ★ 24 12-String: Shimmering doubled 12-string acoustic guitar
      multiLayerEngine.setSingleInstrument("x5d_12_string");
      if (fx) {
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.52);
        fx.chorus.setRate(1.35);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.20);
        fx.reverb.setDecay(1.8);
        fx.masterEq.setHighGain(3.0);
      }
    } else if (mType === "kalimba") {
      // ★ 25 Kalimba: African thumb piano (mbira) with resonant metal tines
      multiLayerEngine.setSingleInstrument("kalimba");
      if (fx) {
        fx.delay.setBypass(false);
        fx.delay.setMix(0.18);
        fx.delay.setDivision(0.375);
        fx.delay.setFeedback(0.25);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.18);
        fx.reverb.setDecay(1.6);
      }
    } else if (mType === "abass") {
      // ★ 26 A. Bass: Warm upright acoustic double bass
      multiLayerEngine.setSingleInstrument("acoustic_bass");
      if (fx) {
        fx.tube.setBypass(false);
        fx.tube.setDrive(0.15);
        fx.tube.setMix(0.25);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.14);
        fx.reverb.setDecay(1.2);
        fx.masterEq.setLowGain(3.0);
      }
    } else if (mType === "koto") {
      // ★ 34 Koto Trem: Japanese plucked zither with rapid tremolo
      multiLayerEngine.setSingleInstrument("x5d_warm_koto");
      if (fx) {
        fx.tremolo.setBypass(false);
        fx.tremolo.setRate(8.0);
        fx.tremolo.setDepth(0.65);
        fx.tremolo.setMix(0.48);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.24);
        fx.reverb.setDecay(2.0);
      }
    } else if (mType === "bell_ring") {
      // ★ 35 Bell Ring: Shimmering metallic bell chime ring
      multiLayerEngine.setSingleInstrument("vibraphone");
      if (fx) {
        fx.flanger.setBypass(false);
        fx.flanger.setMix(0.38);
        fx.flanger.setRate(0.45);
        fx.flanger.setFeedback(0.28);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.35);
        fx.reverb.setDecay(3.5);
      }
    } else if (mType === "slapbass") {
      // ★ Slap Bass: Snappy 88-key electric slap bass
      multiLayerEngine.setSingleInstrument("slap_bass_1");
      if (fx) {
        fx.tube.setBypass(true);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.10);
        fx.reverb.setDecay(0.9);
        fx.masterEq.setLowGain(2.2);
        fx.masterEq.setHighGain(1.8);
      }
    } else if (mType === "synth_bass1") {
      // ★ 36 Synth Bass 1: Punchy analog synth bass
      multiLayerEngine.setSingleInstrument("synth_bass_1");
      if (fx) {
        fx.tube.setBypass(true);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.12);
        fx.reverb.setDecay(1.0);
        fx.masterEq.setLowGain(2.5);
        fx.masterEq.setHighGain(1.0);
      }
    } else if (mType === "solo_synth") {
      // ★ 38 Solo Synth: Singing analog VA lead synth with delay
      multiLayerEngine.setTritonVaProgram({
        ...prog,
        osc1: "sawtooth",
        osc2: "square",
        r1: 1.0,
        r2: 1.005,
        gain1: 0.56,
        gain2: 0.40,
        cutoff: prog.cutoff || 6400,
        Q: prog.Q || 2.4,
        attack: prog.attack ?? 0.008,
        decay: prog.decay ?? 2.2,
        sustain: prog.sustain ?? 0.85,
        release: prog.release ?? 0.35,
      });
      if (fx) {
        fx.delay.setBypass(false);
        fx.delay.setMix(0.28);
        fx.delay.setDivision(0.375);
        fx.delay.setFeedback(0.35);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.25);
        fx.reverb.setDecay(2.6);
      }
    } else if (mType === "organ2") {
      // ★ 39 Pop (Organ 2): Robin S "Show Me Love" Organ Bass
      multiLayerEngine.setSingleInstrument("korg_drawbar_organ");
      if (fx) {
        fx.tube.setBypass(false);
        fx.tube.setDrive(0.22);
        fx.tube.setMix(0.45);
        fx.chorus.setBypass(false);
        fx.chorus.setMix(0.48);
        fx.chorus.setRate(0.90);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.22);
        fx.reverb.setDecay(1.6);
      }
    } else if (mType === "magician") {
      // ★ 40 Magician: Fantasy motion soundscape with breath & bells
      multiLayerEngine.isCombiMode = true;
      multiLayerEngine.activeCombi = null;
      multiLayerEngine.isSynthMode = false;
      multiLayerEngine.layers = [
        { id: 0, name: "Breathy Woodwind Flute", inst: "flute", fx: "clean", gain: 0.85, pan: -0.05, oct: 0, minVel: 1, maxVel: 127, enabled: true },
        { id: 1, name: "Celestial Crystal Bell", inst: "vibraphone", fx: "reverb_hall", gain: 0.70, pan: 0.05, oct: 1, minVel: 20, maxVel: 127, enabled: true },
        { id: 2, name: "M1 Ooh-Ahh Vocal Pad", inst: "choir_aahs", fx: "chorus_lush", gain: 0.65, pan: 0, oct: 0, minVel: 30, maxVel: 127, enabled: true },
        { id: 3, name: "Deep Space Reverb", inst: "string_ensemble_1", fx: "reverb_hall", gain: 0.50, pan: 0, oct: 0, minVel: 50, maxVel: 127, enabled: true },
      ];
      multiLayerEngine.init();
      multiLayerEngine.syncLayerFx();
      multiLayerEngine.notifyLayerChange();
      if (fx) {
        fx.delay.setBypass(false);
        fx.delay.setMix(0.30);
        fx.delay.setDivision(0.375);
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.35);
        fx.reverb.setDecay(3.8);
      }
    } else if (mType === "lore") {
      multiLayerEngine.setSingleInstrument("korg_alto_sax");
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.20);
        fx.reverb.setDecay(2.2);
      }
    } else if (mType === "freshair") {
      multiLayerEngine.setSingleInstrument("korg_electric_piano_1");
      if (fx) {
        fx.reverb.setBypass(false);
        fx.reverb.setMix(0.25);
        fx.reverb.setDecay(2.4);
      }
    }
    } finally {
      if (fx && typeof fx.endProgramFxUpdate === "function") {
        fx.endProgramFxUpdate();
      }
    }
  }

  applyYamahaEosProgram(prog) {
    const fx = audioCore.fxRack;
    const eosType = prog.eosType || "";
    const instId = prog.instId || (eosType.startsWith("eos_") ? eosType : "eos_" + eosType);

    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (e) {}

    // Crucial: Load the unique PCM instrument for each preset
    multiLayerEngine.setSingleInstrument(instId);
    if (!fx) return;

    // Yamaha EOS programs must start from a fully known rack state. A combi
    // can leave dub echo, tape saturation or long reverb tails active; a
    // partial reset lets those leak into DeepRoads as perceived crackle.
    if (typeof fx.beginProgramFxUpdate === "function") {
      fx.beginProgramFxUpdate();
    }
    try {
    // Reset all FX to clean baseline first to prevent unwanted bleed
    if (fx) {
      fx.tube?.setBypass(true);
      fx.autopan?.setBypass(true);
      fx.chorus?.setBypass(true);
      fx.phaser?.setBypass(true);
      fx.flanger?.setBypass(true);
      fx.rotary?.setBypass(true);
      fx.tremolo?.setBypass(true);
      fx.delay?.setBypass(true);
      fx.compressor?.setBypass(true);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setLowGain(0);
      fx.masterEq?.setMidGain(0);
      fx.masterEq?.setHighGain(0);
      // Deterministic compressor state — stale makeup/threshold/ratio leaking
      // between presets was inflating preset loudness inconsistently.
      fx.compressor?.setMakeup(3.0);
      fx.compressor?.setThreshold(-24);
      fx.compressor?.setRatio(4);
      fx.compressor?.setAttack(0.015);
      fx.compressor?.setRelease(0.2);
      fx.compressor?.setMix(0.85);
    }

    if (!fx) return;

    // Preset-specific authentic FX staging
    if (eosType === "dreamn") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.chorus?.setRate(0.85);
      fx.reverb?.setMix(0.28);
      fx.reverb?.setDecay(2.6);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "deeproads") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.22);
      fx.chorus?.setRate(0.45);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "oldroads") {
      fx.autopan?.setBypass(false);
      fx.autopan?.setMix(0.25);
      fx.autopan?.setRate(1.2);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.18);
      fx.reverb?.setMix(0.16);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "wah_clavi") {
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.15);
      fx.delay?.setDivision(0.25);
      fx.delay?.setFeedback(0.20);
      fx.masterEq?.setMidGain(2.0);
      fx.masterEq?.setHighGain(2.5);
    } else if (eosType === "lofi_piano") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.18);
      fx.reverb?.setMix(0.22);
      fx.masterEq?.setLowGain(1.0);
      fx.masterEq?.setHighGain(-1.0);
    } else if (eosType === "cp80") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.chorus?.setRate(1.0);
      fx.reverb?.setMix(0.24);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "tx816") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.38);
      fx.chorus?.setRate(0.95);
      fx.reverb?.setMix(0.25);
      fx.masterEq?.setHighGain(2.0);
    } else if (eosType === "midi_grand") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.15);
      fx.reverb?.setMix(0.22);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "vibes") {
      fx.tremolo?.setBypass(false);
      fx.tremolo?.setRate(4.2);
      fx.tremolo?.setDepth(0.40);
      fx.reverb?.setMix(0.28);
      fx.reverb?.setDecay(2.2);
    } else if (eosType === "eos_saw900") {
      fx.flanger?.setBypass(false);
      fx.flanger?.setMix(0.28);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.28);
      fx.reverb?.setMix(0.24);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "eos_extacy") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.32);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.25);
      fx.reverb?.setMix(0.22);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "thicksaw") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.38);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.25);
      fx.delay?.setDivision(0.375);
      fx.reverb?.setMix(0.26);
      fx.masterEq?.setHighGain(2.0);
    } else if (eosType === "square2") {
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.35);
      fx.reverb?.setMix(0.16);
      fx.masterEq?.setMidGain(1.5);
    } else if (eosType === "seq_ana") {
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.24);
      fx.delay?.setDivision(0.25);
      fx.delay?.setFeedback(0.30);
      fx.reverb?.setMix(0.20);
    } else if (eosType === "sweeppad") {
      fx.phaser?.setBypass(false);
      fx.phaser?.setMix(0.40);
      fx.phaser?.setRate(0.35);
      fx.reverb?.setMix(0.35);
      fx.reverb?.setDecay(3.0);
    } else if (eosType === "warmpad") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.reverb?.setMix(0.32);
      fx.reverb?.setDecay(2.8);
    } else if (eosType === "vocoder" || eosType === "eos_vocoder") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.reverb?.setMix(0.25);
      fx.masterEq?.setMidGain(2.0);
    } else if (eosType === "analog_brass") {
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-18);
      fx.reverb?.setMix(0.20);
      fx.masterEq?.setMidGain(1.0);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "synth_brass") {
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.28);
      fx.reverb?.setMix(0.22);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "organ_60s") {
      fx.rotary?.setBypass(false);
      fx.rotary?.setSpeed("fast");
      fx.rotary?.setMix(0.45);
      fx.reverb?.setMix(0.22);
    } else if (eosType === "rubber_bass") {
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-22);
      fx.masterEq?.setLowGain(2.0);
    } else if (eosType === "seq_bass") {
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.18);
      fx.delay?.setDivision(0.25);
      fx.masterEq?.setLowGain(2.5);
    } else if (eosType === "synbass101") {
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.40);
      fx.masterEq?.setLowGain(3.0);
    } else if (eosType === "jazz_guitar") {
      // Warm, pristine hollow-body archtop jazz guitar tone (Wes Montgomery / Joe Pass / George Benson)
      fx.tube?.setBypass(true);
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-18);
      fx.compressor?.setRatio(2.5);
      fx.compressor?.setAttack(0.012);
      fx.compressor?.setRelease(0.22);
      fx.compressor?.setMakeup(2.2);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.12);
      fx.chorus?.setRate(0.65);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.6);
      fx.masterEq?.setLowGain(1.2);
      fx.masterEq?.setMidGain(1.5);
      fx.masterEq?.setHighGain(0.0);
    } else if (eosType === "upright_bass") {
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-20);
      fx.compressor?.setRatio(3.5);
      fx.compressor?.setMakeup(2.5);
      fx.reverb?.setMix(0.14);
      fx.reverb?.setDecay(1.2);
      fx.masterEq?.setLowGain(3.0);
      fx.masterEq?.setMidGain(1.0);
      fx.masterEq?.setHighGain(-0.5);
    } else if (eosType === "tekk_hit1" || eosType === "tekk_hit2" || eosType === "tekk_hit3") {
      fx.reverb?.setMix(0.25);
      fx.reverb?.setDecay(1.4);
      fx.masterEq?.setLowGain(1.5);
      fx.masterEq?.setHighGain(1.0);

    // ── Omega Premium Elite Collection ──

    } else if (eosType === "fantasia") {
      // Ethereal motion pad with phaser sweep + lush cathedral reverb
      fx.phaser?.setBypass(false);
      fx.phaser?.setMix(0.35);
      fx.phaser?.setRate(0.25);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.28);
      fx.chorus?.setRate(0.55);
      fx.reverb?.setMix(0.38);
      fx.reverb?.setDecay(3.5);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "jp_strings") {
      // JP-8000 lush supersaw strings – wide stereo chorus + hall reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.40);
      fx.chorus?.setRate(0.75);
      fx.reverb?.setMix(0.30);
      fx.reverb?.setDecay(2.8);
      fx.masterEq?.setMidGain(1.0);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "ob_strings") {
      // Oberheim OB-X analog string ensemble – warm ensemble + plate reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.chorus?.setRate(0.90);
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(2.5);
      fx.reverb?.setMix(0.25);
      fx.reverb?.setDecay(2.2);
      fx.masterEq?.setLowGain(1.0);
    } else if (eosType === "euro_hit") {
      // 90s Eurodance orchestral hit stab – punchy compression + gated reverb
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-14);
      fx.compressor?.setRatio(6.0);
      fx.compressor?.setAttack(0.005);
      fx.compressor?.setRelease(0.10);
      fx.compressor?.setMakeup(4.0);
      fx.reverb?.setMix(0.30);
      fx.reverb?.setDecay(0.8);
      fx.masterEq?.setLowGain(2.0);
      fx.masterEq?.setHighGain(2.0);
    } else if (eosType === "acid_bass") {
      // TB-303 acid squelch bass – tube overdrive + resonant filter + tape delay
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.45);
      fx.tube?.setMix(0.60);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.18);
      fx.delay?.setDivision(0.25);
      fx.delay?.setFeedback(0.25);
      fx.reverb?.setMix(0.10);
      fx.masterEq?.setLowGain(3.5);
      fx.masterEq?.setMidGain(2.0);
    } else if (eosType === "funk_gtr") {
      // Disco funk wah guitar – auto-wah + compressor + room reverb
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-18);
      fx.compressor?.setRatio(3.5);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.15);
      fx.reverb?.setMix(0.16);
      fx.reverb?.setDecay(1.2);
      fx.masterEq?.setMidGain(2.0);
      fx.masterEq?.setHighGain(1.5);
    } else if (eosType === "silky_pad") {
      // Ultra-lush dreamy string cloud – slow chorus + deep cathedral reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.38);
      fx.chorus?.setRate(0.40);
      fx.reverb?.setMix(0.40);
      fx.reverb?.setDecay(4.0);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "space_voice") {
      // Ethereal space choir synth vocal – dimension chorus + delay + huge reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.chorus?.setRate(0.65);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.30);
      fx.reverb?.setMix(0.35);
      fx.reverb?.setDecay(3.2);
      fx.masterEq?.setMidGain(1.5);
    } else if (eosType === "rotary_organ") {
      // Fast Leslie rotary Hammond organ
      fx.rotary?.setBypass(false);
      fx.rotary?.setSpeed("fast");
      fx.rotary?.setMix(0.50);
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.25);
      fx.tube?.setMix(0.40);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.4);
    } else if (eosType === "mg_square") {
      // Moog square wave mono lead – overdrive + ping-pong delay
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.30);
      fx.tube?.setMix(0.50);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.24);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.30);
      fx.reverb?.setMix(0.20);
      fx.masterEq?.setMidGain(1.5);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "slow_strings") {
      // Cinematic slow attack orchestral strings – lush ensemble + concert hall
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.30);
      fx.chorus?.setRate(0.55);
      fx.reverb?.setMix(0.32);
      fx.reverb?.setDecay(3.0);
      fx.masterEq?.setLowGain(1.0);
      fx.masterEq?.setMidGain(0.5);
      fx.masterEq?.setHighGain(1.0);
    } else if (eosType === "oct_brass") {
      // Massive octave-layered synth brass – punchy compression + studio plate
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(4.0);
      fx.compressor?.setAttack(0.008);
      fx.compressor?.setMakeup(3.5);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.20);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setMidGain(1.0);
      fx.masterEq?.setHighGain(2.0);
    }
    } finally {
      if (typeof fx.endProgramFxUpdate === "function") {
        fx.endProgramFxUpdate();
      }
    }
  }

  applyUserBankProgram(prog) {
    const fx = audioCore.fxRack;
    const userType = prog.userType || "";
    const instId = prog.instId || "edm_house_piano";

    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (e) {}

    // Route PCM multisample into engine
    multiLayerEngine.setSingleInstrument(instId);

    if (!fx) return;
    if (typeof fx.beginProgramFxUpdate === "function") {
      fx.beginProgramFxUpdate();
    }
    try {
    // Reset FX rack baseline to clean slate
    if (fx) {
      fx.tube?.setBypass(true);
      fx.autopan?.setBypass(true);
      fx.chorus?.setBypass(true);
      fx.phaser?.setBypass(true);
      fx.flanger?.setBypass(true);
      fx.rotary?.setBypass(true);
      fx.tremolo?.setBypass(true);
      fx.delay?.setBypass(true);
      fx.compressor?.setBypass(true);
      fx.bitcrusher?.setBypass(true);
      fx.reverb?.setBypass(false);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setLowGain(0);
      fx.masterEq?.setMidGain(0);
      fx.masterEq?.setHighGain(0);
      // Deterministic compressor state — stale makeup/threshold/ratio leaking
      // between presets was inflating preset loudness inconsistently.
      fx.compressor?.setMakeup(3.0);
      fx.compressor?.setThreshold(-24);
      fx.compressor?.setRatio(4);
      fx.compressor?.setAttack(0.015);
      fx.compressor?.setRelease(0.2);
      fx.compressor?.setMix(0.85);
    }

    if (!fx) return;

    // --- USER BANK B: House & Garage Classics ---
    if (userType === "house_piano") {
      // 90s House Piano - Clean punchy compression + stereo plate reverb
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(3.2);
      fx.compressor?.setAttack(0.015);
      fx.compressor?.setMakeup(2.2);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.10);
      fx.chorus?.setRate(0.8);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "korg_organ") {
      // Genuine Korg Triton Techno Rock Organ - Fast Leslie rotary + subtle tube warmth
      fx.rotary?.setBypass(false);
      fx.rotary?.setSpeed("fast");
      fx.rotary?.setMix(0.48);
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.18);
      fx.tube?.setMix(0.25);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.6);
      fx.masterEq?.setMidGain(1.0);
    } else if (userType === "river_bass1") {
      // River House Bass 1 - Tight punchy compression + low end warmth
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-22);
      fx.compressor?.setRatio(4.0);
      fx.compressor?.setAttack(0.010);
      fx.compressor?.setRelease(0.12);
      fx.compressor?.setMakeup(3.0);
      fx.reverb?.setMix(0.06);
      fx.reverb?.setDecay(0.8);
      fx.masterEq?.setLowGain(2.5);
      fx.masterEq?.setMidGain(-0.5);
    } else if (userType === "dx_funkbass") {
      // DX Funk Slap - Snappy slap compression + subtle chorus
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-18);
      fx.compressor?.setRatio(3.5);
      fx.compressor?.setAttack(0.008);
      fx.compressor?.setMakeup(2.5);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.12);
      fx.chorus?.setRate(1.0);
      fx.reverb?.setMix(0.10);
      fx.reverb?.setDecay(1.0);
      fx.masterEq?.setLowGain(2.0);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "club_saw1") {
      // Club Saw Lead 1 - Stereo ensemble + stereo tape delay
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.28);
      fx.chorus?.setRate(0.85);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.18);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.22);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(2.2);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "club_brass") {
      // Vital Club Brass Lead - Punch limiter + studio plate
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(4.0);
      fx.compressor?.setAttack(0.006);
      fx.compressor?.setMakeup(2.5);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.15);
      fx.chorus?.setRate(0.7);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setMidGain(1.0);
    } else if (userType === "hiq_bass") {
      // HiQ Deep Bass - Clean heavy sub punch
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-22);
      fx.compressor?.setRatio(4.5);
      fx.compressor?.setAttack(0.010);
      fx.compressor?.setRelease(0.10);
      fx.compressor?.setMakeup(3.5);
      fx.reverb?.setMix(0.05);
      fx.reverb?.setDecay(0.6);
      fx.masterEq?.setLowGain(2.5);
    } else if (userType === "mika_piano") {
      // Mika Dance Piano - Heavy club chord punch + plate reverb
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-18);
      fx.compressor?.setRatio(3.0);
      fx.compressor?.setAttack(0.020);
      fx.compressor?.setMakeup(2.5);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "river_bass2") {
      // River Sub Bass 2 - Smooth low-end analog warmth
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.14);
      fx.tube?.setMix(0.20);
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-22);
      fx.compressor?.setRatio(4.0);
      fx.compressor?.setAttack(0.012);
      fx.compressor?.setMakeup(3.0);
      fx.masterEq?.setLowGain(3.0);
      fx.masterEq?.setMidGain(-1.0);
    }

    // --- USER BANK C: EDM & Festival Anthems ---
    else if (userType === "iconic_lead1") {
      // Stadium EDM Anthem Lead 1 - Wide stereo + ping-pong delay + hall reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.25);
      fx.chorus?.setRate(0.85);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.25);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(2.2);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "iconic_lead2") {
      // Festival Melbourne Screamer - Controlled presence + concert hall
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.20);
      fx.tube?.setMix(0.28);
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(3.5);
      fx.compressor?.setAttack(0.008);
      fx.compressor?.setMakeup(2.5);
      fx.reverb?.setMix(0.24);
      fx.reverb?.setDecay(2.4);
      fx.masterEq?.setMidGain(1.2);
    } else if (userType === "supersaw_jp80") {
      // Authentic JP-8000 SuperSaw Stack - Massive unison chorus + tape delay
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.chorus?.setRate(0.75);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.20);
      fx.delay?.setDivision(0.25);
      fx.delay?.setFeedback(0.22);
      fx.reverb?.setMix(0.25);
      fx.reverb?.setDecay(2.8);
      fx.masterEq?.setLowGain(1.0);
      fx.masterEq?.setHighGain(0.8);
    } else if (userType === "bigroom_saw") {
      // Big Room Festival Saw - Punch limiter + concert hall
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-15);
      fx.compressor?.setRatio(4.5);
      fx.compressor?.setAttack(0.005);
      fx.compressor?.setMakeup(2.8);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.25);
      fx.chorus?.setRate(0.8);
      fx.reverb?.setMix(0.26);
      fx.reverb?.setDecay(2.5);
      fx.masterEq?.setMidGain(0.8);
    } else if (userType === "trance_oct") {
      // Shimmering Euro Anthem Trance Octave - Dimension chorus + ping-pong
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.28);
      fx.chorus?.setRate(0.65);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.28);
      fx.reverb?.setMix(0.26);
      fx.reverb?.setDecay(2.8);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "retro_synthbass1") {
      // Punch Synth Bass - Punchy low-end control
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-22);
      fx.compressor?.setRatio(4.5);
      fx.compressor?.setAttack(0.010);
      fx.compressor?.setRelease(0.12);
      fx.compressor?.setMakeup(3.0);
      fx.masterEq?.setLowGain(2.5);
    } else if (userType === "rave_brass_stab") {
      // Rave Brass Stab - Heavy overdrive + short gated reverb for punch
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.35);
      fx.tube?.setMix(0.40);
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-14);
      fx.compressor?.setRatio(5.0);
      fx.compressor?.setAttack(0.004);
      fx.compressor?.setMakeup(3.0);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(0.8);
      fx.masterEq?.setMidGain(1.5);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "k2500_oohs") {
      // Kurzweil K-2500 Voice Oohs - Shimmer chorus + deep cathedral
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.32);
      fx.chorus?.setRate(0.50);
      fx.reverb?.setMix(0.35);
      fx.reverb?.setDecay(3.5);
      fx.masterEq?.setLowGain(0.5);
    } else if (userType === "gus_voice") {
      // GUS Synth Voice - Slow phaser + chorus + cathedral reverb
      fx.phaser?.setBypass(false);
      fx.phaser?.setMix(0.22);
      fx.phaser?.setRate(0.35);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.22);
      fx.chorus?.setRate(0.60);
      fx.reverb?.setMix(0.30);
      fx.reverb?.setDecay(3.0);
      fx.masterEq?.setMidGain(1.0);
    }

    // --- USER BANK D: Techno, Trance & Underground ---
    else if (userType === "warehouse_saw") {
      // Techno Warehouse Saw - Controlled overdrive + tight dark room
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.24);
      fx.tube?.setMix(0.32);
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(3.5);
      fx.compressor?.setAttack(0.008);
      fx.compressor?.setMakeup(2.5);
      fx.reverb?.setMix(0.18);
      fx.reverb?.setDecay(1.4);
      fx.masterEq?.setMidGain(1.5);
    } else if (userType === "trance_synth") {
      // Euro Trance Synth - Stereo flanger + ping-pong delay + concert hall
      fx.flanger?.setBypass(false);
      fx.flanger?.setMix(0.20);
      fx.flanger?.setRate(0.4);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.25);
      fx.reverb?.setMix(0.26);
      fx.reverb?.setDecay(2.6);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "berlin_sub") {
      // Berlin Sub Bass - Heavy low-end sub boost + tight compression
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-24);
      fx.compressor?.setRatio(5.0);
      fx.compressor?.setAttack(0.015);
      fx.compressor?.setRelease(0.15);
      fx.compressor?.setMakeup(3.8);
      fx.masterEq?.setLowGain(3.5);
      fx.masterEq?.setHighGain(-1.5);
    } else if (userType === "club_saw2") {
      // Detuned Club Saw 2 - Punch compressor + stereo tape delay
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-15);
      fx.compressor?.setRatio(4.0);
      fx.compressor?.setAttack(0.008);
      fx.compressor?.setMakeup(2.5);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.20);
      fx.delay?.setDivision(0.25);
      fx.delay?.setFeedback(0.22);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setMidGain(1.0);
    } else if (userType === "trance_oct2") {
      // Trance Synth Oct2 - Massive octave stack + concert hall
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.30);
      fx.chorus?.setRate(0.70);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.25);
      fx.reverb?.setMix(0.28);
      fx.reverb?.setDecay(3.0);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "saw_gs") {
      // Saw Wave GS - Warm analog chorus + plate reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.26);
      fx.chorus?.setRate(0.65);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(2.0);
      fx.masterEq?.setMidGain(0.8);
    } else if (userType === "acid_resonator") {
      // Screaming TB-303 Acid Resonator - Overdrive drive + resonant tape delay
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.28);
      fx.tube?.setMix(0.38);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.18);
      fx.delay?.setDivision(0.25);
      fx.delay?.setFeedback(0.25);
      fx.reverb?.setMix(0.10);
      fx.reverb?.setDecay(1.0);
      fx.masterEq?.setLowGain(2.5);
      fx.masterEq?.setMidGain(1.8);
    } else if (userType === "doctor_solo") {
      // Doctor Solo Lead - Piercing pitch overdrive + ping-pong delay
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.20);
      fx.tube?.setMix(0.28);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.22);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.26);
      fx.reverb?.setMix(0.24);
      fx.reverb?.setDecay(2.5);
      fx.masterEq?.setMidGain(1.2);
    }

    // --- USER BANK E: Studio Rompler & GM2 Elite (Jnsgm2.sf2) ---
    else if (userType === "jns_rhodes") {
      // Vintage Mark I Rhodes - Warm suitcase bell-tine EP + stereo chorus + studio plate
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.35);
      fx.chorus?.setRate(0.95);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(1.8);
      fx.masterEq?.setLowGain(1.0);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "jns_hammond") {
      // Gospel Hammond B3 - Fast rotary speaker + warm tube drive + plate reverb
      fx.rotary?.setBypass(false);
      fx.rotary?.setSpeed("fast");
      fx.rotary?.setMix(0.50);
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.16);
      fx.tube?.setMix(0.20);
      fx.reverb?.setMix(0.20);
      fx.reverb?.setDecay(1.5);
      fx.masterEq?.setMidGain(0.8);
    } else if (userType === "jns_shakuhachi") {
      // Bamboo Shakuhachi Flute - Breathy bamboo flute + ping-pong delay + cathedral hall
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.24);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.30);
      fx.reverb?.setMix(0.30);
      fx.reverb?.setDecay(3.0);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "jns_fingered_bass") {
      // Classic Fingered Bass - Punch compressor + warm low end + subtle room
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-20);
      fx.compressor?.setRatio(3.8);
      fx.compressor?.setAttack(0.010);
      fx.compressor?.setRelease(0.12);
      fx.compressor?.setMakeup(3.0);
      fx.reverb?.setMix(0.08);
      fx.reverb?.setDecay(0.8);
      fx.masterEq?.setLowGain(2.5);
      fx.masterEq?.setMidGain(0.5);
    } else if (userType === "jns_charang") {
      // Charang Screamer - Overdrive lead + tape delay + concert hall
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.18);
      fx.tube?.setMix(0.24);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.24);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.28);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(2.2);
      fx.masterEq?.setMidGain(1.5);
    } else if (userType === "jns_5th_saw") {
      // 5th Power Saw Lead - Parallel 5th rave lead + ensemble chorus + ping-pong delay
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.32);
      fx.chorus?.setRate(0.85);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.20);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.22);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(2.4);
      fx.masterEq?.setHighGain(0.5);
    } else if (userType === "jns_halo_pad") {
      // Ethereal Halo Pad - Roland D-50 / JV choir pad + phaser swirl + cathedral hall
      fx.phaser?.setBypass(false);
      fx.phaser?.setMix(0.35);
      fx.phaser?.setRate(0.4);
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.30);
      fx.chorus?.setRate(0.65);
      fx.reverb?.setMix(0.38);
      fx.reverb?.setDecay(3.8);
      fx.masterEq?.setLowGain(1.0);
    } else if (userType === "jns_bowed_glass") {
      // Bowed Crystal Glass - Acoustic glass texture + flanger + wide shimmer delay
      fx.flanger?.setBypass(false);
      fx.flanger?.setMix(0.28);
      fx.flanger?.setRate(0.5);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.18);
      fx.delay?.setDivision(0.5);
      fx.delay?.setFeedback(0.30);
      fx.reverb?.setMix(0.35);
      fx.reverb?.setDecay(3.5);
    } else if (userType === "jns_sitar") {
      // Mystic Sitar & Drone - Exotic sitar pluck + compressor + room ambience
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-16);
      fx.compressor?.setRatio(3.2);
      fx.compressor?.setAttack(0.008);
      fx.compressor?.setMakeup(2.0);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.15);
      fx.delay?.setDivision(0.375);
      fx.delay?.setFeedback(0.18);
      fx.reverb?.setMix(0.22);
      fx.reverb?.setDecay(1.6);

    // ── DJ Legends: Iconic Presets ──
    } else if (userType === "animals_pluck") {
      // Martin Garrix Animals - Aggressive big room pluck + short room
      fx.compressor?.setBypass(false);
      fx.compressor?.setThreshold(-14);
      fx.compressor?.setRatio(6.0);
      fx.compressor?.setAttack(0.003);
      fx.compressor?.setMakeup(3.0);
      fx.tube?.setBypass(false);
      fx.tube?.setDrive(0.22);
      fx.tube?.setMix(0.30);
      fx.reverb?.setMix(0.12);
      fx.reverb?.setDecay(0.6);
      fx.masterEq?.setMidGain(2.0);
      fx.masterEq?.setHighGain(-0.5);
    } else if (userType === "marshmello_lead") {
      // Marshmello Happier - Bright future bass + shimmer reverb
      fx.chorus?.setBypass(false);
      fx.chorus?.setMix(0.28);
      fx.chorus?.setRate(0.60);
      fx.delay?.setBypass(false);
      fx.delay?.setMix(0.18);
      fx.delay?.setDivision(0.5);
      fx.delay?.setFeedback(0.25);
      fx.reverb?.setMix(0.30);
      fx.reverb?.setDecay(2.5);
      fx.masterEq?.setLowGain(0.5);
      fx.masterEq?.setHighGain(1.0);
    }
    } finally {
      if (typeof fx.endProgramFxUpdate === "function") {
        fx.endProgramFxUpdate();
      }
    }
  }
}
