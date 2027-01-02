/**
 * Compact User SoundFont (.sf2) & WAV (.wav) Import Modal.
 * Hydrates and manages user-imported `.sgig` banks inside MAIN, STAGE, and SPLIT.
 */

import { audioCore } from "../audio/audio-core.js";
import { rustBridge } from "../audio/rust-native-bridge.js";
import {
  multiLayerEngine,
  getUserBanks,
  registerUserBank,
  unregisterUserBank,
} from "../audio/multi-layer-engine.js";
import { getComponent } from "./component-registry.js";
import { recordSessionEvent } from "../storage/session-timeline.js";
import { saveAutoGigBackupBeforeRiskyChange } from "../storage/auto-gig-backup.js";
import { syncActivePatchFxMemory } from "../storage/fx-patch-memory-runtime.js";
import { escapeHtml } from "../utils/escape-html.js";
import { sgIcon } from "../utils/icons.js";
import {
  DEFAULT_WAV_ROOT_NOTE,
  detectedWavRootNote,
  wavRootNoteOptions,
} from "../utils/wav-root-note.js";

const MODAL_ID = "sg-user-import-modal";
const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];

function midiNoteLabel(note) {
  const n = Math.max(0, Math.min(127, Math.round(note)));
  const oct = Math.floor(n / 12) - 1;
  return `${NOTE_NAMES[n % 12]}${oct} (${n})`;
}

export class UserSoundImportModal {
  constructor() {
    this.el = null;
    this.picked = null;
    this.wavRoot = DEFAULT_WAV_ROOT_NOTE;
    this.selectedPreset = null;
    this.searchQuery = "";
    this.statusMsg = "";
    this.statusTone = "info";
    this.busy = false;
  }

  _ensureMounted() {
    if (this.el && document.body.contains(this.el)) return this.el;
    const wrap = document.createElement("div");
    wrap.id = MODAL_ID;
    wrap.className = "sg-user-import-overlay";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "Import User SoundFont or WAV");
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap) this.close();
    });
    document.body.appendChild(wrap);
    this.el = wrap;
    return wrap;
  }

  async open() {
    const el = this._ensureMounted();
    this.statusMsg = "";
    this.statusTone = "info";
    if (rustBridge.enabled) {
      const banks = await rustBridge.listUserBanks();
      banks.forEach((b) => registerUserBank(b));
    }
    this.render();
    el.classList.add("open");
  }

  close() {
    if (this.el) {
      this.el.classList.remove("open");
    }
  }

  _setStatus(msg, tone = "info") {
    this.statusMsg = msg;
    this.statusTone = tone;
    this.render();
  }

  async _handlePick() {
    if (this.busy) return;
    this.busy = true;
    this._setStatus("Opening file picker…", "info");
    try {
      const res = await rustBridge.pickUserSound();
      this.busy = false;
      if (!res || res.cancelled) {
        this._setStatus("", "info");
        return;
      }
      if (!res.ok) {
        this._setStatus(res.error || "Could not load selected file.", "error");
        return;
      }
      this.picked = res;
      const detectedRoot = detectedWavRootNote(res);
      this.wavRoot = detectedRoot ?? DEFAULT_WAV_ROOT_NOTE;
      this.searchQuery = "";
      this.selectedPreset =
        res.kind === "sf2" &&
        Array.isArray(res.presets) &&
        res.presets.length > 0
          ? res.presets[0]
          : null;
      this._setStatus(
        res.kind === "sf2"
          ? `Loaded SF2 (${res.presets?.length || 0} presets). Pick one and tap Import.`
          : `Ready to import WAV: ${res.name || "sample"}.${
              detectedRoot !== null
                ? ` Root note detected from file: ${midiNoteLabel(detectedRoot)}.`
                : ""
            }`,
        "ok",
      );
    } catch (err) {
      this.busy = false;
      this._setStatus(String(err?.message || err || "Picker failed"), "error");
    }
  }

  async _handleImport() {
    if (!this.picked || this.busy) return;
    const nameInput = this.el?.querySelector("#sg-ui-name");
    const rootInput = this.el?.querySelector("#sg-ui-root");
    const kind = this.picked.kind;
    const customName =
      nameInput?.value?.trim() ||
      this.selectedPreset?.name ||
      this.picked.name ||
      "User Sound";
    const rootNote = Math.max(
      0,
      Math.min(127, parseInt(rootInput?.value || "60", 10) || 60),
    );
    const keepTemp = kind === "sf2";

    this.busy = true;
    saveAutoGigBackupBeforeRiskyChange();
    this._setStatus("Converting to lossless .sgig…", "info");
    try {
      const res = await rustBridge.importUserSound({
        path: this.picked.path,
        kind,
        bank: this.selectedPreset?.bank ?? 0,
        program: this.selectedPreset?.program ?? 0,
        rootNote,
        name: customName,
        keepTemp,
      });
      this.busy = false;
      if (!res || !res.ok) {
        recordSessionEvent("patch-import-error", `User sound import failed: ${customName}`, { error: res?.error || "unknown" });
        this._setStatus(res?.error || "Import failed.", "error");
        return;
      }
      const registered = registerUserBank({ id: res.id, name: res.name });
      recordSessionEvent("patch-import", `User sound imported: ${res.name}`, { id: res.id, name: res.name });
      if (registered) {
        this._activateUserBankWithFxReset(registered.id);
        try {
          localStorage.setItem("soundgig_triton_browse_mode", "BANKS");
          localStorage.setItem("soundgig_triton_active_bank", "MY_USER");
        } catch (_e) {}
        const triton = getComponent("tritonConsole");
        if (triton) {
          triton.browseMode = "BANKS";
          triton.activeBankId = "MY_USER";
          triton._gridCellCache = null;
          triton.render?.();
        }
      }
      this._setStatus(
        `Imported "${res.name}" to MY USER — ready to play (also in STAGE & SPLIT).`,
        "ok",
      );
    } catch (err) {
      this.busy = false;
      this._setStatus(String(err?.message || err || "Import failed"), "error");
    }
  }

  _activateUserBankWithFxReset(id) {
    try {
      localStorage.removeItem("soundgig_active_patch_id");
    } catch (_e) {}
    const triton = getComponent("tritonConsole");
    if (triton) triton.activeProg = null;
    multiLayerEngine.setSingleInstrument?.(id);
    if (rustBridge.enabled) {
      rustBridge.syncPatchNow(multiLayerEngine);
    }
    if (audioCore.fxRack?.beginProgramFxUpdate) {
      audioCore.fxRack.beginProgramFxUpdate();
      audioCore.fxRack.endProgramFxUpdate?.();
    } else {
      try {
        syncActivePatchFxMemory({ forceRecall: true });
      } catch (_e) {}
    }
  }

  async _handlePlayUserBank(id) {
    if (!id) return;
    this._activateUserBankWithFxReset(id);
    this._setStatus(
      `Loaded "${id.replace(/^user_/, "").replace(/_/g, " ")}" on keyboard.`,
      "ok",
    );
  }

  async _handleDeleteUserBank(id) {
    if (!id || this.busy) return;
    this.busy = true;
    try {
      const res = await rustBridge.deleteUserBank(id);
      this.busy = false;
      if (res?.ok) {
        unregisterUserBank(id);
        this._setStatus("Deleted user sound.", "info");
      } else {
        this._setStatus(res?.error || "Could not delete sound.", "error");
      }
    } catch (err) {
      this.busy = false;
      this._setStatus(String(err?.message || err || "Delete failed"), "error");
    }
  }

  render() {
    if (!this.el) return;
    const banks = getUserBanks();
    const presets = Array.isArray(this.picked?.presets)
      ? this.picked.presets
      : [];
    const q = this.searchQuery.trim().toLowerCase();
    const filtered = q
      ? presets.filter(
          (p) =>
            String(p.name || "")
              .toLowerCase()
              .includes(q) || `${p.bank}:${p.program}`.includes(q),
        )
      : presets;
    const displayName = this.selectedPreset?.name || this.picked?.name || "";
    const statusHtml = this.statusMsg
      ? `<div class="sg-ui-status sg-ui-status--${escapeHtml(this.statusTone)}">${escapeHtml(this.statusMsg)}</div>`
      : "";

    const presetListHtml =
      this.picked?.kind === "sf2"
        ? `
          <div class="sg-ui-section">
            <div class="sg-ui-row">
              <label class="sg-ui-label" for="sg-ui-preset-search">SF2 PRESETS (${filtered.length}/${presets.length})</label>
              <input id="sg-ui-preset-search" type="search" class="sg-ui-input" placeholder="Search presets…" value="${escapeHtml(this.searchQuery)}" />
            </div>
            <div class="sg-ui-preset-list" role="listbox" aria-label="SF2 Presets">
              ${filtered
                .slice(0, 120)
                .map((p) => {
                  const sel =
                    this.selectedPreset &&
                    this.selectedPreset.bank === p.bank &&
                    this.selectedPreset.program === p.program;
                  return `<button type="button" class="sg-ui-preset-item${sel ? " active" : ""}" data-bank="${p.bank}" data-prog="${p.program}" data-pname="${escapeHtml(p.name)}">
                    <span class="sg-ui-preset-code">${String(p.bank).padStart(3, "0")}:${String(p.program).padStart(3, "0")}</span>
                    <span class="sg-ui-preset-name">${escapeHtml(p.name)}</span>
                  </button>`;
                })
                .join("")}
            </div>
          </div>`
        : "";

    const wavRootHtml =
      this.picked?.kind === "wav"
        ? `
          <div class="sg-ui-row sg-ui-row--inline">
            <label class="sg-ui-label" for="sg-ui-root">ROOT NOTE</label>
            <select id="sg-ui-root" class="sg-ui-input sg-ui-select">
              ${wavRootNoteOptions(this.wavRoot)
                .map(
                  (n) =>
                    `<option value="${n}"${n === this.wavRoot ? " selected" : ""}>${midiNoteLabel(n)}</option>`,
                )
                .join("")}
            </select>
          </div>`
        : "";

    const pickedFormHtml = this.picked
      ? `
          <div class="sg-ui-import-form">
            ${presetListHtml}
            <div class="sg-ui-row sg-ui-row--inline">
              <label class="sg-ui-label" for="sg-ui-name">DISPLAY NAME</label>
              <input id="sg-ui-name" type="text" maxlength="64" class="sg-ui-input" value="${escapeHtml(displayName)}" placeholder="My Custom Patch" />
            </div>
            ${wavRootHtml}
            <div class="sg-ui-actions">
              <button type="button" class="sg-ui-btn sg-ui-btn--primary" id="sg-ui-import-btn"${this.busy ? " disabled" : ""}>${sgIcon("upload", 13)}<span>IMPORT &amp; LOAD</span></button>
              <button type="button" class="sg-ui-btn" id="sg-ui-repick-btn"${this.busy ? " disabled" : ""}>PICK ANOTHER FILE</button>
            </div>
          </div>`
      : `
          <div class="sg-ui-empty">
            <p>Import your own <strong>.sf2 SoundFont</strong> or <strong>.wav sample</strong> into the persistent <strong>USER</strong> bank. Imported sounds work in <strong>MAIN</strong>, <strong>STAGE</strong> (4-layer Combis), and <strong>SPLIT</strong>.</p>
            <button type="button" class="sg-ui-btn sg-ui-btn--primary" id="sg-ui-pick-btn"${this.busy ? " disabled" : ""}>${sgIcon("upload", 13)}<span>PICK .SF2 OR .WAV FILE</span></button>
          </div>`;

    const listHtml = banks.length
      ? banks
          .map(
            (b) => `
            <div class="sg-ui-bank-row">
              <span class="sg-ui-bank-badge">USER</span>
              <span class="sg-ui-bank-name">${escapeHtml(b.name)}</span>
              <button type="button" class="sg-ui-btn sg-ui-btn--sm" data-play-id="${escapeHtml(b.id)}">${sgIcon("play", 10)}<span>PLAY</span></button>
              <button type="button" class="sg-ui-btn sg-ui-btn--sm sg-ui-btn--danger" data-del-id="${escapeHtml(b.id)}" aria-label="Delete ${escapeHtml(b.name)}">${sgIcon("close", 12)}</button>
            </div>`,
          )
          .join("")
      : `<div class="sg-ui-bank-empty">No user sounds imported yet.</div>`;

    this.el.innerHTML = `
      <div class="sg-user-import-card">
        <div class="sg-ui-header">
          <div class="sg-ui-title-wrap">
            <span class="sg-ui-eyebrow">CUSTOM SAMPLES · .SF2 &amp; .WAV</span>
            <div class="sg-ui-title">USER SOUNDFONT &amp; WAV IMPORT</div>
          </div>
          <button type="button" class="sg-ui-close" id="sg-ui-close-btn" aria-label="Close">${sgIcon("close", 14)}</button>
        </div>
        ${statusHtml}
        ${pickedFormHtml}
        <div class="sg-ui-library">
          <div class="sg-ui-label">IMPORTED USER SOUNDS (${banks.length})</div>
          <div class="sg-ui-bank-list">${listHtml}</div>
        </div>
      </div>
    `;

    this.el
      .querySelector("#sg-ui-close-btn")
      ?.addEventListener("click", () => this.close());
    this.el
      .querySelector("#sg-ui-pick-btn")
      ?.addEventListener("click", () => this._handlePick());
    this.el
      .querySelector("#sg-ui-repick-btn")
      ?.addEventListener("click", () => this._handlePick());
    this.el
      .querySelector("#sg-ui-import-btn")
      ?.addEventListener("click", () => this._handleImport());

    this.el.querySelector("#sg-ui-root")?.addEventListener("change", (e) => {
      const n = parseInt(e.target.value, 10);
      if (Number.isInteger(n)) this.wavRoot = Math.max(0, Math.min(127, n));
    });

    const searchEl = this.el.querySelector("#sg-ui-preset-search");
    if (searchEl) {
      searchEl.addEventListener("input", (e) => {
        this.searchQuery = e.target.value || "";
        this.render();
        const nextSearch = this.el?.querySelector("#sg-ui-preset-search");
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(
            this.searchQuery.length,
            this.searchQuery.length,
          );
        }
      });
    }

    this.el.querySelectorAll(".sg-ui-preset-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bank = parseInt(btn.dataset.bank || "0", 10);
        const program = parseInt(btn.dataset.prog || "0", 10);
        const name = btn.dataset.pname || "";
        this.selectedPreset = { bank, program, name };
        this.render();
      });
    });

    this.el.querySelectorAll("[data-play-id]").forEach((btn) => {
      btn.addEventListener("click", () =>
        this._handlePlayUserBank(btn.dataset.playId),
      );
    });

    this.el.querySelectorAll("[data-del-id]").forEach((btn) => {
      btn.addEventListener("click", () =>
        this._handleDeleteUserBank(btn.dataset.delId),
      );
    });
  }
}

export const userSoundImportModal = new UserSoundImportModal();
