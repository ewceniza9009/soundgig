// @ts-check
/**
 * SoundGig Native Rust Audio & MIDI Bridge (Tauri v2 and Android)
 *
 * In native SoundGig Studio builds, audio synthesis,
 * .sgig lossless sample playback, studio DSP FX, Tonic Drone, Master WAV recording,
 * and USB hardware MIDI use the Rust core and platform-native host.
 *
 * The WebView handles UI rendering and control dispatch. Browser-only builds use
 * the separate Web Audio fallback and do not enable this bridge.
 */

import { MASTER_GAIN_MAX, masterGainFromPercent } from "./master-volume.js";
import { batterySaver } from "../utils/battery-saver.js";
import {
  getVelocityCurve,
  onVelocityCurveChange,
  toNativeVelCurve,
} from "../midi/velocity-curve.js";
import { scaleLock } from "../midi/scale-lock.js";
import { recordSessionEvent } from "../storage/session-timeline.js";
import {
  readSpeakerReliefMode,
  resolveSpeakerReliefActive,
} from "./speaker-relief-mode.js";

/** @type {Record<string, number>} */
const DRONE_PROFILE_MAP = {
  sympad: 0,
  limen: 1,
  vela: 2,
  arco: 3,
  sympad_limen: 4,
  cello_vela: 5,
  calliope_arco: 6,
  warm: 7,
  shimmer: 8,
  sub: 9,
  air: 10,
  cathedral: 11,
};

/**
 * @typedef {{
 *   invoke(cmd: string, argsJson?: string): string | null | undefined,
 *   noteOn?: (note: number, velocity: number) => void,
 *   noteOff?: (note: number) => void,
 *   sustain?: (down: boolean) => void,
 *   pitchBend?: (semitones: number) => void,
 *   modWheel?: (amount: number) => void,
 *   filterCutoff?: (scale: number) => void,
 *   filterCutoffQ?: (scale: number, resonance: number) => void
 * }} AndroidBridge
 * @typedef {Window & {
 *   __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<any> },
 *   __SOUNDGIG_ANDROID__?: AndroidBridge,
 *   __SOUNDGIG_NATIVE__?: boolean,
 *   rustBridge?: RustNativeBridge
 * }} SoundGigWindow
 * @typedef {{
 *   midiPill: HTMLElement | null,
 *   latVal: HTMLElement | null,
 *   latPill: HTMLElement | null,
 *   memPill: HTMLElement | null,
 *   soundCockpit: HTMLElement | null,
 *   patchLoadBadge: HTMLElement | null
 * }} HudRefs
 * @typedef {{
 *   heldNotesLo?: number,
 *   heldNotesHi?: number,
 *   heldNotes2?: number,
 *   heldNotes3?: number,
 *   midiActivity?: boolean,
 *   loading?: boolean,
 *   activeVoices?: number,
 *   sustainEvent?: number,
 *   programChange?: number,
 *   ccEvents?: Array<[number, number]>,
 *   midiConnected?: boolean,
 *   midiDevice?: string,
 *   latencyMs?: number,
 *   audioDevice?: string,
 *   audioRoute?: string,
 *   audioFormat?: string,
 *   mmap?: boolean,
 *   burstMode?: number,
 *   streamDeviceId?: number,
 *   framesPerBurst?: number,
 *   bufferFrames?: number,
 *   sharingMode?: string,
 *   sampleRate?: number,
 *   xrunCount?: number,
 *   renderUs?: number,
 *   ramMb?: number,
 *   ramBudgetMb?: number,
 *   patchLoading?: boolean,
 *   patchLoadError?: string | null
 * }} TelemetrySnapshot
 */

/** @type {Record<string, number>} */
const DRONE_NOTE_MAP = {
  C: 36,
  "C#": 37,
  Db: 37,
  D: 38,
  Eb: 39,
  "D#": 39,
  E: 40,
  F: 41,
  "F#": 42,
  Gb: 42,
  G: 43,
  Ab: 44,
  "G#": 44,
  A: 45,
  Bb: 46,
  "A#": 46,
  B: 47,
};

const CONTROL_PLANE_ERROR_COMMANDS = new Set([
  "sg_sync_patch",
  "sg_sync_fx",
  "sg_sync_server_start",
  "sg_sync_server_stop",
  "sg_sync_server_status",
  "sg_sync_server_set_backup",
  "sg_sync_server_take_pending",
  "sg_sync_peer_pair",
  "sg_sync_peer_fetch",
  "sg_sync_peer_send",
  "sg_set_audio_device",
  "sg_set_midi_device",
  "sg_recorder_toggle",
  "sg_share_recording",
]);

export const ALLOWED_NATIVE_COMMANDS = new Set([
  "sg_show_window",
  "sg_note_on",
  "sg_note_off",
  "sg_sustain",
  "sg_sostenuto",
  "sg_soft_pedal",
  "sg_pitch_bend",
  "sg_mod_wheel",
  "sg_expression",
  "sg_filter_cutoff",
  "sg_panic",
  "sg_play_bank_note",
  "sg_stop_bank_note",
  "sg_stop_one_shots",
  "sg_sync_patch",
  "sg_sync_fx",
  "sg_set_master_volume",
  "sg_set_drone",
  "sg_set_speaker_relief",
  "sg_set_performance",
  "sg_set_arp",
  "sg_set_cue_routing",
  "sg_telemetry",
  "sg_list_devices",
  "sg_set_audio_device",
  "sg_set_midi_device",
  "sg_trim_cache",
  "sg_media_playback_state",
  "sg_set_orientation_mode",
  "sg_soundbank_status",
  "sg_download_soundbank_pack",
  "sg_list_user_banks",
  "sg_pick_user_sound",
  "sg_import_user_sound",
  "sg_delete_user_bank",
  "sg_recorder_toggle",
  "sg_share_recording",
  "pick_media",
  "read_media",
  "revoke_media",
  "revoke_all_media",
  "load_persistent_trial_vault",
  "save_persistent_trial_vault",
  "get_machine_code",
  "get_entitlement",
  "has_feature",
  "import_license_code",
  "import_license_file",
  "clear_license",
  "sg_ai_chat_completion",
  "sg_export_file",
]);

/** @returns {((cmd: string, args?: Record<string, unknown>) => Promise<any>) | null} */
function getTauriInvoke() {
  if (typeof window === "undefined") return null;
  const win = /** @type {SoundGigWindow} */ (window);
  // S-1: withGlobalTauri is disabled; route exclusively via internal Tauri v2 IPC.
  return typeof win.__TAURI_INTERNALS__?.invoke === "function"
    ? win.__TAURI_INTERNALS__.invoke.bind(win.__TAURI_INTERNALS__)
    : null;
}

/** @returns {AndroidBridge | null} */
function getAndroidBridge() {
  if (typeof window === "undefined") return null;
  const win = /** @type {SoundGigWindow} */ (window);
  return win.__SOUNDGIG_ANDROID__ && typeof win.__SOUNDGIG_ANDROID__.invoke === "function"
    ? win.__SOUNDGIG_ANDROID__
    : null;
}

export const isNativeRust = !!(getTauriInvoke() || getAndroidBridge());

if (typeof window !== "undefined") {
  /** @type {SoundGigWindow} */ (window).__SOUNDGIG_NATIVE__ = isNativeRust;
  if (getAndroidBridge() && typeof document !== "undefined") {
    document.documentElement.classList.add("sg-android-native");
  }
}

class RustNativeBridge {
  constructor() {
    this.enabled = isNativeRust;
    /** @type {TelemetrySnapshot | null} */
    this.telemetry = null;
    this.patchLoading = false;
    this._patchQueued = false;
    this._patchSyncGen = 0;
    this._fxQueued = false;
    this._fxSyncGen = 0;
    /** @type {Set<ReturnType<typeof setTimeout>>} */
    this._scheduledTimers = new Set();
    this._prevHeld = [0, 0, 0, 0];
    this._pollInFlight = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._pollTimer = null;
    this._pollRunning = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._midiActivityTimer = null;
    this._lastActivityAt = 0;
    this._lastTimelineMidiDevice = null;
    this._lastTimelineOutput = null;
    this._lastTimelinePatchLoading = null;
    this._lastTimelinePatchError = "";
    /** @type {HudRefs | null} */
    this._hudRefs = null;
    /** @type {{ midiConnected: boolean | null, midiTitle: string | null, latText: string | null, latWarm: boolean | null, latHot: boolean | null, latTitle: string | null, memText: string | null, memState: string | null, loading: boolean | null }} */
    this._lastHudState = {
      midiConnected: null,
      midiTitle: null,
      latText: null,
      latWarm: null,
      latHot: null,
      latTitle: null,
      memText: null,
      memState: null,
      loading: null,
    };
    /** @type {(() => void) | null} */
    this._visibilityHandler = null;
    /** @type {any} */
    this._engineRef = null;
    /** @type {any} */
    this._fxRackRef = null;
    /** @type {Set<(snapshot: TelemetrySnapshot) => void>} */
    this._telemetryListeners = new Set();
    /** @type {Set<(evt: { cmd: string, error: string }) => void>} */
    this._errorListeners = new Set();
    /** @type {Map<string, number>} */
    this._lastErrorEmitByCmd = new Map();
    /** @type {{ handleControlChange?: (ch: number, cc: number, val: number) => boolean, handleProgramChange?: (p: number) => boolean, onControllerDetected?: (name: string) => any, isLearningActive?: () => boolean } | null} */
    this._midiControlSink = null;
    this._lastDetectedMidiDevice = "";
    this._perfSyncBound = false;
    /** @type {boolean | null} */
    this._lastSpeakerReliefSent = null;
  }

  /** @param {any} sink */
  setMidiControlSink(sink) {
    this._midiControlSink = sink || null;
  }

  /**
   * Subscribe to non-note native control-plane errors (sync/device/recorder).
   * Returns an unsubscribe function.
   * @param {(evt: { cmd: string, error: string }) => void} listener
   * @returns {() => void}
   */
  onError(listener) {
    if (typeof listener !== "function") return () => {};
    this._errorListeners.add(listener);
    return () => {
      this._errorListeners.delete(listener);
    };
  }

  /**
   * @param {string} cmd
   * @param {unknown} err
   */
  _emitControlError(cmd, err) {
    if (!this._errorListeners.size) return;
    if (!CONTROL_PLANE_ERROR_COMMANDS.has(cmd)) return;
    const now = Date.now();
    const prevMs = this._lastErrorEmitByCmd.get(cmd) || 0;
    if (now - prevMs < 400) return;
    this._lastErrorEmitByCmd.set(cmd, now);
    const error =
      err instanceof Error
        ? err.message
        : typeof err === "string"
          ? err
          : String(err || "unknown_error");
    for (const fn of this._errorListeners) {
      try {
        fn({ cmd, error });
      } catch {
        // Never allow UI listeners to break bridge dispatch
      }
    }
  }

  /**
   * @param {string} cmd
   * @param {Record<string, unknown>} [args]
   * @returns {Promise<any>}
   */
  _invoke(cmd, args) {
    if (typeof cmd !== "string" || !ALLOWED_NATIVE_COMMANDS.has(cmd)) {
      console.warn(`[SoundGig Native Bridge] Blocked non-allowlisted command: ${String(cmd)}`);
      return Promise.resolve(null);
    }
    const noResult = () =>
      cmd === "import_license_code"
        ? {
            success: false,
            error: "SG-LIC-DIAG-4: native bridge returned no import result.",
          }
        : null;
    const tauriFn = getTauriInvoke();
    if (tauriFn) {
      try {
        return Promise.resolve(tauriFn(cmd, args))
          .then((res) => {
            if (
              res &&
              typeof res === "object" &&
              res.ok === false &&
              res.error !== "stale_fx_seq" &&
              res.error !== "stale_patch_seq"
            ) {
              this._emitControlError(cmd, res.error || "command_rejected");
            }
            return res;
          })
          .catch((err) => {
            console.warn(`[SoundGig Rust IPC] ${cmd} failed:`, err);
            this._emitControlError(cmd, err);
            return noResult();
          });
      } catch (err) {
        console.warn(`[SoundGig Rust IPC] ${cmd} failed:`, err);
        this._emitControlError(cmd, err);
        return Promise.resolve(noResult());
      }
    }
    const android = getAndroidBridge();
    if (android) {
      try {
        const raw = android.invoke(cmd, args ? JSON.stringify(args) : "");
        if (!raw || raw === "null") return Promise.resolve(noResult());
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          typeof parsed === "object" &&
          parsed.ok === false &&
          parsed.error !== "stale_fx_seq" &&
          parsed.error !== "stale_patch_seq"
        ) {
          this._emitControlError(cmd, parsed.error || "command_rejected");
        }
        return Promise.resolve(parsed);
      } catch (err) {
        console.warn(`[SoundGig Android Bridge] ${cmd} failed:`, err);
        this._emitControlError(cmd, err);
        return Promise.resolve(noResult());
      }
    }
    return Promise.resolve(noResult());
  }

  _schedule(when, ctxTime, fn) {
    if (!when || when <= 0 || !ctxTime || when <= ctxTime + 0.002) {
      fn();
      return;
    }
    const delayMs = Math.max(0, (when - ctxTime) * 1000);
    const id = setTimeout(() => {
      this._scheduledTimers.delete(id);
      fn();
    }, delayMs);
    this._scheduledTimers.add(id);
  }

  clearScheduled() {
    for (const id of this._scheduledTimers) {
      clearTimeout(id);
    }
    this._scheduledTimers.clear();
  }

  noteOn(note, velocity = 95, when = 0, ctxTime = 0) {
    if (!this.enabled) return;
    this.wakeTelemetry();
    const n = Math.max(0, Math.min(127, Math.round(note)));
    const v = Math.max(1, Math.min(127, Math.round(velocity)));
    this._schedule(when, ctxTime, () => {
      const android = getAndroidBridge();
      if (android && typeof android.noteOn === "function") {
        android.noteOn(n, v);
        return;
      }
      this._invoke("sg_note_on", { note: n, velocity: v });
    });
  }

  noteOff(note, when = 0, ctxTime = 0) {
    if (!this.enabled) return;
    this.wakeTelemetry();
    const n = Math.max(0, Math.min(127, Math.round(note)));
    this._schedule(when, ctxTime, () => {
      const android = getAndroidBridge();
      if (android && typeof android.noteOff === "function") {
        android.noteOff(n);
        return;
      }
      this._invoke("sg_note_off", { note: n });
    });
  }

  sustain(down) {
    if (!this.enabled) return;
    const android = getAndroidBridge();
    if (android && typeof android.sustain === "function") {
      android.sustain(!!down);
      return;
    }
    this._invoke("sg_sustain", { down: !!down });
  }

  sostenuto(down) {
    if (!this.enabled) return;
    this._invoke("sg_sostenuto", { down: !!down });
  }

  softPedal(down) {
    if (!this.enabled) return;
    this._invoke("sg_soft_pedal", { down: !!down });
  }

  pitchBend(semitones) {
    if (!this.enabled) return;
    const st = Number(semitones) || 0;
    const android = getAndroidBridge();
    if (android && typeof android.pitchBend === "function") {
      android.pitchBend(st);
      return;
    }
    this._invoke("sg_pitch_bend", { semitones: st });
  }

  modWheel(amount) {
    if (!this.enabled) return;
    const amt = Number(amount) || 0;
    const android = getAndroidBridge();
    if (android && typeof android.modWheel === "function") {
      android.modWheel(amt);
      return;
    }
    this._invoke("sg_mod_wheel", { amount: amt });
  }

  expression(amount) {
    if (!this.enabled) return;
    this._invoke("sg_expression", { amount: Number(amount) || 1 });
  }

  /**
   * @param {number} scale
   * @param {number} [resonance]
   */
  filterCutoff(scale, resonance = 0) {
    if (!this.enabled) return;
    const sc = Number(scale);
    const val = Number.isFinite(sc) ? sc : 1.0;
    const q = Number(resonance);
    const qVal = Number.isFinite(q) && q > 0.01 ? Math.max(0.5, Math.min(8.0, q)) : 0;
    const android = getAndroidBridge();
    if (android && typeof android.filterCutoffQ === "function") {
      android.filterCutoffQ(val, qVal);
      return;
    }
    if (qVal <= 0 && android && typeof android.filterCutoff === "function") {
      android.filterCutoff(val);
      return;
    }
    this._invoke("sg_filter_cutoff", { scale: val, resonance: qVal });
  }

  panic() {
    if (!this.enabled) return;
    this.clearScheduled();
    this._invoke("sg_panic");
  }

  playBankNote(inst, note = 60, velocity = 110, gain = 1.0, when = 0, ctxTime = 0) {
    if (!this.enabled || !inst) return false;
    const n = Math.max(0, Math.min(127, Math.round(note)));
    const v = Math.max(1, Math.min(127, Math.round(velocity)));
    const g = Number.isFinite(gain) ? Math.max(0.05, Math.min(MASTER_GAIN_MAX, gain)) : 1.0;
    this._schedule(when, ctxTime, () => {
      this._invoke("sg_play_bank_note", {
        inst: String(inst),
        note: n,
        velocity: v,
        gain: g,
      });
    });
    return true;
  }

  stopBankNote(note, when = 0, ctxTime = 0) {
    if (!this.enabled) return;
    const n = Math.max(0, Math.min(127, Math.round(note)));
    this._schedule(when, ctxTime, () => {
      this._invoke("sg_stop_bank_note", { note: n });
    });
  }

  stopOneShots() {
    if (!this.enabled) return;
    this._invoke("sg_stop_one_shots");
  }

  setMasterVolumePct(pct) {
    if (!this.enabled) return;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const gain = masterGainFromPercent(clamped);
    this._invoke("sg_set_master_volume", { gain });
  }

  syncDrone(droneEngine) {
    if (!this.enabled || !droneEngine) return;
    const active = !!droneEngine.activeKey;
    const rootNote = DRONE_NOTE_MAP[droneEngine.activeKey] ?? 36;
    const profile = DRONE_PROFILE_MAP[droneEngine.currentProfile] ?? 0;
    const volume = Math.max(0, Math.min(1, Number(droneEngine.volume ?? 0.45)));
    const tone = Math.max(0, Math.min(1, Number(droneEngine.tone ?? 0.45)));
    const brightnessHz = 200 * Math.pow(9500 / 200, tone);
    this._invoke("sg_set_drone", {
      enabled: active,
      rootNote,
      profile,
      volume,
      brightnessHz,
    });
  }

  /**
   * Opt-in Android internal-speaker relief (95 Hz HPF + -3 dB trim; OFF by default).
   * @param {boolean} enabled
   */
  setSpeakerRelief(enabled) {
    if (!this.enabled) return;
    const active = Boolean(enabled);
    this._lastSpeakerReliefSent = active;
    this._invoke("sg_set_speaker_relief", { enabled: active });
  }

  /**
   * Applies the user's `off | auto | on` Speaker Relief mode for the active route.
   * Only sends to native when the effective boolean changes.
   * @param {string | null | undefined} [audioRoute]
   */
  syncSpeakerReliefForRoute(audioRoute = this.telemetry?.audioRoute) {
    if (!this.enabled) return false;
    const active = resolveSpeakerReliefActive(readSpeakerReliefMode(), audioRoute);
    if (this._lastSpeakerReliefSent !== active) {
      this.setSpeakerRelief(active);
    }
    return active;
  }

  syncPerformance(scaleName, scaleRoot, velCurve) {
    if (!this.enabled) return;
    this._invoke("sg_set_performance", {
      scale: String(scaleName || "chromatic"),
      scaleRoot: Number(scaleRoot) || 0,
      velCurve: String(velCurve || "linear"),
    });
  }

  syncCurrentPerformance() {
    if (!this.enabled) return;
    const scaleId = scaleLock.isLocked ? scaleLock.scaleId : "chromatic";
    const scaleRoot = Number(scaleLock.rootNote) || 0;
    const velCurve = toNativeVelCurve(getVelocityCurve());
    this.syncPerformance(scaleId, scaleRoot, velCurve);
  }

  bindPerformanceSync() {
    if (!this.enabled || this._perfSyncBound) return;
    this._perfSyncBound = true;
    onVelocityCurveChange(() => this.syncCurrentPerformance());
    scaleLock.addListener(() => this.syncCurrentPerformance());
    this.syncCurrentPerformance();
    this.syncSpeakerReliefForRoute(this.telemetry?.audioRoute);
  }

  /** @param {any} arp */
  syncArp(arp) {
    if (!this.enabled || !arp) return;
    const active =
      typeof arp.isNativeArpActive === "function"
        ? !!arp.isNativeArpActive()
        : !!arp.enabled;
    this._invoke("sg_set_arp", {
      enabled: active,
      latch: false,
      pattern: String(arp.pattern || "up"),
      division: String(arp.rate || "1/8"),
      bpm: Number(arp.bpm) || 120,
      octaves: Number(arp.octaves) || 1,
      gate: Number(arp.gate) || 0.75,
      swing: Number.isFinite(Number(arp.swing)) ? Number(arp.swing) : 0,
    });
  }

  _extractVaSpec(prog) {
    if (!prog || typeof prog !== "object") return null;
    return {
      osc1: prog.osc1 || null,
      osc2: prog.osc2 || null,
      r1: typeof prog.r1 === "number" ? prog.r1 : null,
      r2: typeof prog.r2 === "number" ? prog.r2 : null,
      gain1: typeof prog.gain1 === "number" ? prog.gain1 : null,
      gain2: typeof prog.gain2 === "number" ? prog.gain2 : null,
      gain3: typeof prog.gain3 === "number" ? prog.gain3 : null,
      cutoff: typeof prog.cutoff === "number" ? prog.cutoff : null,
      q: typeof prog.Q === "number" ? prog.Q : null,
      attack: typeof prog.attack === "number" ? prog.attack : null,
      decay: typeof prog.decay === "number" ? prog.decay : null,
      sustain: typeof prog.sustain === "number" ? prog.sustain : null,
      release: typeof prog.release === "number" ? prog.release : null,
      glide: typeof prog.glide === "number" ? prog.glide : null,
    };
  }

  _buildBaseLayers(mle, keyLow = 0, keyHigh = 127) {
    const out = [];

    if (mle.isTritonVaMode && mle.activeTritonVaProg) {
      const p = mle.activeTritonVaProg;
      const o1 = String(p.osc1 || "sawtooth").toLowerCase();
      const o2 = String(p.osc2 || "sawtooth").toLowerCase();
      const isSoftWave =
        (o1 === "sine" || o1 === "triangle") &&
        (o2 === "sine" || o2 === "triangle");
      out.push({
        name: p.name || p.id || "Triton VA",
        inst: null,
        vaProgId: p.id || null,
        vaSpec: this._extractVaSpec(p),
        enabled: true,
        mute: false,
        solo: false,
        gain: isSoftWave ? 1.24 : 1.0,
        pan: 0,
        oct: 0,
        keyLow,
        keyHigh,
        velLow: 1,
        velHigh: 127,
        sustainEnabled: true,
        fxBypass: false,
        cutoffHz: p.cutoff || 6000,
        attackS: p.attack || 0.008,
        releaseS: p.release || 0.35,
      });
      return out;
    }

    const finiteNum = (v, fb) =>
      typeof v === "number" && Number.isFinite(v) ? v : fb;

    if (mle.isCombiMode && Array.isArray(mle.layers)) {
      const hasSolo = mle.layers.some((l) => l && l.solo);
      for (let i = 0; i < mle.layers.length; i++) {
        const l = mle.layers[i];
        if (!l || !l.enabled) continue;
        if (hasSolo && !l.solo) continue;
        const isBass =
          i > 0 &&
          /(bass|sub)/i.test(`${l.name || ""} ${l.inst || ""}`);
        const isPad = i > 0 && mle.isPadSound?.(l.inst || l.name);
        const lKeyLow = Math.max(keyLow, finiteNum(l.minNote, 0));
        const lKeyHigh = Math.min(
          keyHigh,
          finiteNum(l.maxNote, isBass ? 60 : 127),
        );
        if (lKeyLow > lKeyHigh) continue;

        const isVaLayer =
          (typeof l.inst === "string" && l.inst.startsWith("va:")) ||
          (!l.inst && Boolean(l.vaProg));
        const vaProg = isVaLayer ? l.vaProg || null : null;
        const vaId = isVaLayer
          ? vaProg?.id ||
            (typeof l.inst === "string" && l.inst.startsWith("va:")
              ? l.inst.slice(3)
              : null)
          : null;

        const rawInst =
          !vaId && l.inst
            ? typeof mle.resolveBankKey === "function"
              ? mle.resolveBankKey(l.inst)
              : l.inst
            : null;

        out.push({
          name: l.name || rawInst || vaId || `Layer ${i + 1}`,
          inst: rawInst,
          vaProgId: vaId,
          vaSpec: vaProg ? this._extractVaSpec(vaProg) : null,
          enabled: true,
          mute: !!l.muted,
          solo: !!l.solo,
          gain: finiteNum(l.gain, 0.85) * (isPad ? 0.68 : 1.0),
          pan: finiteNum(Number(l.pan), 0),
          oct: Math.max(-3, Math.min(3, Math.round(finiteNum(l.oct, 0)))),
          keyLow: Math.max(0, Math.min(127, Math.round(lKeyLow))),
          keyHigh: Math.max(0, Math.min(127, Math.round(lKeyHigh))),
          velLow: Math.max(1, Math.min(127, Math.round(finiteNum(l.minVel, 1)))),
          velHigh: Math.max(1, Math.min(127, Math.round(finiteNum(l.maxVel, 127)))),
          sustainEnabled: l.sustain !== false,
          expressionEnabled: l.expressionEnabled !== false,
          modWheelEnabled: l.modWheelEnabled !== false,
          fxBypass: l.fx === "none" || l.fxBypass === true,
          fxSend: Math.max(0, Math.min(1, finiteNum(l.fxSend, 1.0))),
          cutoffHz: finiteNum(l.cutoffHz, 18000),
          hpfHz: finiteNum(l.hpfHz, 0),
          eqLowDb: Math.max(-12, Math.min(12, finiteNum(l.eqLowDb, 0))),
          eqMidDb: Math.max(-12, Math.min(12, finiteNum(l.eqMidDb, 0))),
          eqHighDb: Math.max(-12, Math.min(12, finiteNum(l.eqHighDb, 0))),
          attackS: finiteNum(l.attackS, isPad ? 0.14 : 0.004),
          releaseS: finiteNum(l.releaseS, isPad ? 0.95 : 0.34),
        });
      }
      if (out.length > 0) return out;
    }

    // Single Program mode
    const inst = mle.activeSingleInst || "acoustic_grand_piano";
    const resolved =
      typeof mle.resolveBankKey === "function"
        ? mle.resolveBankKey(inst)
        : inst;
    const singleLayer0 = mle.layers?.[0];
    out.push({
      name: resolved,
      inst: resolved,
      vaProgId: null,
      vaSpec: null,
      enabled: true,
      mute: false,
      solo: false,
      gain: 0.95,
      pan: 0,
      oct: 0,
      keyLow,
      keyHigh,
      velLow: 1,
      velHigh: 127,
      sustainEnabled: true,
      fxBypass: false,
      cutoffHz: finiteNum(singleLayer0?.cutoffHz, 18000),
      attackS: finiteNum(singleLayer0?.attackS, 0.004),
      releaseS: finiteNum(singleLayer0?.releaseS, 0.34),
    });
    return out;
  }

  queuePatchSync(mle) {
    if (!this.enabled || !mle) return;
    this._engineRef = mle;
    if (this._patchQueued) return;
    this._patchQueued = true;
    const gen = this._patchSyncGen;
    queueMicrotask(() => {
      if (gen !== this._patchSyncGen) return;
      this._patchQueued = false;
      this.syncPatchNow(this._engineRef);
    });
  }

  syncPatchNow(mle) {
    if (!this.enabled || !mle) return;
    this._patchSyncGen += 1;
    this._patchQueued = false;
    this._engineRef = mle;
    let layers = [];
    let name = mle.activeCombi?.name || mle.activeTritonVaProg?.name || mle.activeSingleInst || "SoundGig";

    if (mle.isSplitMode) {
      const splitPt = Math.max(24, Math.min(108, mle.splitPointMidi || 60));
      const lower = typeof mle.splitZone === "function" ? mle.splitZone("lower") : null;
      const upper = typeof mle.splitZone === "function" ? mle.splitZone("upper") : null;

      if (lower && lower.inst && lower.inst !== "current_stack") {
        const vaId = lower.vaProg?.id || (lower.inst.startsWith("va:") ? lower.inst.slice(3) : null);
        const resolvedLowerInst = vaId
          ? null
          : typeof mle.resolveBankKey === "function"
            ? mle.resolveBankKey(lower.inst)
            : lower.inst;
        layers.push({
          name: lower.name || lower.inst,
          inst: resolvedLowerInst,
          vaProgId: vaId,
          vaSpec: lower.vaProg ? this._extractVaSpec(lower.vaProg) : null,
          enabled: true,
          mute: false,
          solo: false,
          gain: lower.gain ?? 0.9,
          pan: lower.pan ?? 0,
          oct: lower.oct ?? 0,
          keyLow: 0,
          keyHigh: splitPt - 1,
          velLow: 1,
          velHigh: 127,
          sustainEnabled: true,
          fxBypass: false,
          cutoffHz: 18000,
          attackS: 0.004,
          releaseS: 0.32,
        });
      } else {
        layers.push(...this._buildBaseLayers(mle, 0, splitPt - 1));
      }

      if (upper && upper.inst && upper.inst !== "current_stack") {
        const vaId = upper.vaProg?.id || (upper.inst.startsWith("va:") ? upper.inst.slice(3) : null);
        const resolvedUpperInst = vaId
          ? null
          : typeof mle.resolveBankKey === "function"
            ? mle.resolveBankKey(upper.inst)
            : upper.inst;
        layers.push({
          name: upper.name || upper.inst,
          inst: resolvedUpperInst,
          vaProgId: vaId,
          vaSpec: upper.vaProg ? this._extractVaSpec(upper.vaProg) : null,
          enabled: true,
          mute: false,
          solo: false,
          gain: upper.gain ?? 0.9,
          pan: upper.pan ?? 0,
          oct: upper.oct ?? 0,
          keyLow: splitPt,
          keyHigh: 127,
          velLow: 1,
          velHigh: 127,
          sustainEnabled: true,
          fxBypass: false,
          cutoffHz: 18000,
          attackS: 0.004,
          releaseS: 0.32,
        });
      } else {
        layers.push(...this._buildBaseLayers(mle, splitPt, 127));
      }
      name = `Split @ ${splitPt}`;
    } else {
      layers = this._buildBaseLayers(mle, 0, 127);
    }

    this._syncSeq = (this._syncSeq || 0) + 1;
    if (getAndroidBridge()) {
      this.patchLoading = true;
    }
    const resPromise = this._invoke("sg_sync_patch", {
      seq: this._syncSeq,
      payload: {
        name: String(name),
        layers: layers.slice(0, 8),
      },
    });
    resPromise.then((res) => {
      if (
        res &&
        typeof res === "object" &&
        res.ok === false &&
        res.error !== "stale_patch_seq"
      ) {
        this.patchLoading = false;
        console.warn("[SoundGig Native Bridge] sg_sync_patch rejected:", res.error || "unknown");
      }
    });
    return resPromise;
  }

  queueFxSync(fxRack) {
    if (!this.enabled || !fxRack) return;
    this._fxRackRef = fxRack;
    if (this._fxQueued) return;
    this._fxQueued = true;
    const gen = this._fxSyncGen;
    queueMicrotask(() => {
      if (gen !== this._fxSyncGen) return;
      this._fxQueued = false;
      this.syncFxNow(this._fxRackRef);
    });
  }

  syncFxNow(fxRack) {
    if (!this.enabled || !fxRack) return;
    this._fxSyncGen += 1;
    this._fxQueued = false;
    this._fxRackRef = fxRack;

    const num = (v, fallback) =>
      typeof v === "number" && Number.isFinite(v) ? v : fallback;

    const reverbMix = fxRack.reverb?.enabled
      ? num(fxRack.reverb.mix, 0.28)
      : fxRack.springReverb?.enabled
        ? num(fxRack.springReverb.mix, 0.32)
        : fxRack.gatedReverb?.enabled
          ? num(fxRack.gatedReverb.mix, 0.35)
          : 0.0;

    const reverbDecaySec = fxRack.reverb?.enabled
      ? num(fxRack.reverb.decay, 2.2)
      : fxRack.springReverb?.enabled
        ? num(fxRack.springReverb.decay, 1.8)
        : fxRack.gatedReverb?.enabled
          ? Math.max(0.4, num(fxRack.gatedReverb.gateHoldMs, 350) / 300)
          : 1.6;
    const reverbDecayNorm = Math.max(
      0.15,
      Math.min(0.95, 0.38 + (reverbDecaySec / 6.5) * 0.55),
    );

    const delayEnabled =
      fxRack.delay?.enabled || fxRack.slapback?.enabled || fxRack.dubEcho?.enabled;
    const delayMix = fxRack.delay?.enabled
      ? num(fxRack.delay.mix, 0.28)
      : fxRack.dubEcho?.enabled
        ? num(fxRack.dubEcho.mix, 0.38)
        : fxRack.slapback?.enabled
          ? num(fxRack.slapback.mix, 0.30)
          : 0.0;

    // PingPongDelay stores bpm + division (beats of a whole note: 0.375 = dotted 8th)
    const pingPongMs = (() => {
      const bpm = Math.max(40, Math.min(240, num(fxRack.delay?.bpm, 120)));
      const div = Math.max(0.0625, Math.min(1.5, num(fxRack.delay?.division, 0.375)));
      return (60000 / bpm) * div * 2.0;
    })();
    const delayMs = fxRack.delay?.enabled
      ? pingPongMs
      : fxRack.slapback?.enabled
        ? num(fxRack.slapback.delayTime, 0.115) * 1000
        : fxRack.dubEcho?.enabled
          ? num(fxRack.dubEcho.time, 0.375) * 1000
          : 340;
    const delayFeedback = fxRack.delay?.enabled
      ? num(fxRack.delay.feedback, 0.40)
      : fxRack.dubEcho?.enabled
        ? num(fxRack.dubEcho.feedback, 0.55)
        : 0.22;

    const tubeMix = num(fxRack.tube?.mix, 1.0);
    const tremDepth = num(fxRack.tremolo?.depth, 0.65) * num(fxRack.tremolo?.mix, 1.0);
    const chorusAmt = fxRack.chorus?.enabled
      ? num(fxRack.chorus.mix, 0.40) * (0.55 + 0.45 * num(fxRack.chorus.depth, 0.6))
      : fxRack.flanger?.enabled
        ? num(fxRack.flanger.mix, 0.45) * (0.55 + 0.45 * num(fxRack.flanger.depth, 0.7))
        : 0.0;
    const shimmerAmt = fxRack.shimmerReverb?.enabled
      ? num(fxRack.shimmerReverb.mix, 0.45) *
        (0.5 + 0.5 * num(fxRack.shimmerReverb.shimmerAmount, 0.8))
      : 0.0;
    const widthVal = fxRack.stereoWidener?.enabled
      ? 1.0 +
        Math.max(0, num(fxRack.stereoWidener.width, 1.5) - 0.5) *
          0.6 *
          num(fxRack.stereoWidener.mix, 1.0)
      : 1.0;

    // Master EQ uses lowShelf / midPeak / highShelf BiquadFilterNodes (plus direct dB fields for suspended ctx)
    const eqOn = fxRack.masterEq?.enabled !== false;
    const eqLow = eqOn
      ? num(fxRack.masterEq?.lowDb ?? fxRack.masterEq?.lowShelf?.gain?.value, 0.0)
      : 0.0;
    const eqMid = eqOn
      ? num(fxRack.masterEq?.midDb ?? fxRack.masterEq?.midPeak?.gain?.value, 0.0)
      : 0.0;
    const eqHigh = eqOn
      ? num(fxRack.masterEq?.highDb ?? fxRack.masterEq?.highShelf?.gain?.value, 0.0)
      : 0.0;

    // Leslie Rotary uses speedMode ("fast" | "slow" | "chorale") + mix
    const rotaryVal = fxRack.rotary?.enabled
      ? (() => {
          const fast =
            String(fxRack.rotary.speedMode || "").toLowerCase() === "fast";
          const mix = Math.max(0.15, num(fxRack.rotary.mix, 0.75));
          return fast ? Math.max(0.65, mix) : Math.min(0.45, 0.18 + mix * 0.25);
        })()
      : 0.0;

    const autoPanDepth = fxRack.autopan?.enabled
      ? num(fxRack.autopan.depth, 0.75) * num(fxRack.autopan.mix, 0.85)
      : 0.0;

    const tapeSatVal = fxRack.tapeSat?.enabled
      ? Math.max(0.08, num(fxRack.tapeSat.drive, 0.45) * num(fxRack.tapeSat.mix, 0.85))
      : 0.0;

    const lofiVal = fxRack.vinylLoFi?.enabled
      ? Math.max(
          0.12,
          num(fxRack.vinylLoFi.mix, 0.65) *
            (0.5 + 0.5 * num(fxRack.vinylLoFi.wowDepth, 0.6)),
        )
      : fxRack.bitcrusher?.enabled
        ? Math.max(
            0.15,
            num(fxRack.bitcrusher.mix, 0.65) *
              (0.4 + 0.6 * (1.0 - Math.min(1, num(fxRack.bitcrusher.bits, 8) / 16))),
          )
        : 0.0;

    const compVal = fxRack.compressor?.enabled
      ? Math.max(
          0.15,
          num(fxRack.compressor.mix, 0.85) *
            Math.min(1.0, (num(fxRack.compressor.ratio, 4) - 1) / 8 + 0.25),
        )
      : 0.0;

    const formantVal = fxRack.talkbox?.enabled
      ? Math.max(0.15, num(fxRack.talkbox.mix, 0.75))
      : fxRack.autoWah?.enabled
        ? Math.max(0.15, num(fxRack.autoWah.mix, 0.65) * 0.8)
        : 0.0;

    const fxPayload = {
      drive_amount: fxRack.tube?.enabled
        ? Math.max(0.05, Math.min(1.0, num(fxRack.tube.drive, 0.45) * tubeMix))
        : fxRack.bitcrusher?.enabled
          ? Math.max(0.0, Math.min(0.85, num(fxRack.bitcrusher.drive, 0.25) * num(fxRack.bitcrusher.mix, 0.7)))
          : 0.0,
      tremolo_depth: fxRack.tremolo?.enabled
        ? Math.max(0.05, Math.min(1.0, tremDepth))
        : 0.0,
      tremolo_hz: Math.max(0.5, Math.min(14.0, num(fxRack.tremolo?.rate, 4.5))),
      chorus_mix: Math.max(0.0, Math.min(1.0, chorusAmt)),
      delay_mix: delayEnabled ? Math.max(0, Math.min(0.90, delayMix)) : 0.0,
      delay_ms: Math.max(40, Math.min(1500, delayMs)),
      delay_feedback: Math.max(0, Math.min(0.85, delayFeedback)),
      reverb_mix: Math.max(0, Math.min(0.95, reverbMix)),
      reverb_decay: reverbDecayNorm,
      reverb_predelay_ms: Math.max(0, Math.min(100, num(fxRack.reverb?.preDelayMs, 18))),
      reverb_damping: (() => {
        const hz = Math.max(1000, Math.min(12000, num(fxRack.reverb?.dampingHz, 4400)));
        // Map 1000Hz (dark/warm -> 0.78) to 12000Hz (bright/open -> 0.08), 4400Hz -> ~0.42
        return Math.max(0.05, Math.min(0.85, 0.85 - ((hz - 1000) / 11000) * 0.77));
      })(),
      shimmer_mix: Math.max(0, Math.min(0.95, shimmerAmt)),
      stereo_width: Math.max(1.0, Math.min(2.0, widthVal)),
      master_gain: masterGainFromPercent(this._engineRef?._masterPct ?? 80),
      eq_low_db: Math.max(-12, Math.min(12, eqLow)),
      eq_mid_db: Math.max(-12, Math.min(12, eqMid)),
      eq_high_db: Math.max(-12, Math.min(12, eqHigh)),
      phaser_mix: fxRack.phaser?.enabled
        ? Math.max(0.05, Math.min(1.0, num(fxRack.phaser.mix, 0.55)))
        : 0.0,
      rotary_speed: Math.max(0.0, Math.min(1.0, rotaryVal)),
      autopan_depth: Math.max(0.0, Math.min(1.0, autoPanDepth)),
      autopan_hz: Math.max(0.2, Math.min(8.0, num(fxRack.autopan?.rate, 2.1))),
      tape_sat: Math.max(0.0, Math.min(1.0, tapeSatVal)),
      lofi_amount: Math.max(0.0, Math.min(1.0, lofiVal)),
      comp_amount: Math.max(0.0, Math.min(1.0, compVal)),
      comp_release_ms: Math.max(
        20,
        Math.min(1000, Math.round(num(fxRack.compressor?.release, 0.14) * 1000)),
      ),
      formant_mix: Math.max(0.0, Math.min(1.0, formantVal)),
    };

    this._syncSeq = (this._syncSeq || 0) + 1;
    const resPromise = this._invoke("sg_sync_fx", {
      seq: this._syncSeq,
      fx: fxPayload,
    });
    resPromise.then((res) => {
      if (
        res &&
        typeof res === "object" &&
        res.ok === false &&
        res.error !== "stale_fx_seq"
      ) {
        console.warn("[SoundGig Native Bridge] sg_sync_fx rejected:", res.error || "unknown");
      }
    });
    return resPromise;
  }

  async listDevices() {
    if (!this.enabled) return null;
    return await this._invoke("sg_list_devices");
  }

  async setAudioDevice(device, bufferFrames) {
    if (!this.enabled) return null;
    return await this._invoke("sg_set_audio_device", {
      device: device || null,
      bufferFrames: Number(bufferFrames) || 0,
    });
  }

  async setMidiDevice(port) {
    if (!this.enabled) return null;
    return await this._invoke("sg_set_midi_device", { port: port || null });
  }

  async toggleNativeRecorder() {
    if (!this.enabled) return null;
    return await this._invoke("sg_recorder_toggle");
  }

  async shareRecording(path) {
    if (!this.enabled || !path) return null;
    return await this._invoke("sg_share_recording", { path: String(path) });
  }

  /** Ask native Android host to trim cold .sgig banks from RAM (active patch stays pinned). */
  async trimNativeCache(targetMb = 64) {
    if (!this.enabled) return null;
    const clamped = Math.max(32, Math.min(512, Math.round(Number(targetMb) || 64)));
    const res = await this._invoke("sg_trim_cache", { targetMb: clamped });
    this.wakeTelemetry();
    return res;
  }

  /** Fetch a fresh TelemetrySnapshot immediately and mirror it into the HUD. */
  async refreshTelemetry() {
    if (!this.enabled) return null;
    const t = await this._invoke("sg_telemetry");
    if (t) this.applyTelemetrySnapshot(t);
    return this.telemetry;
  }

  /** Notify Android host of active Media Player playback so Foreground Service keeps background audio alive. */
  setMediaPlaybackState(playing, title = "") {
    if (!this.enabled || !getAndroidBridge()) return;
    this._invoke("sg_media_playback_state", {
      playing: Boolean(playing),
      title: String(title || "").slice(0, 120),
    }).catch(() => {});
  }

  onTelemetry(fn) {
    if (typeof fn === "function") this._telemetryListeners.add(fn);
    return () => this._telemetryListeners.delete(fn);
  }

  wakeTelemetry() {
    this._lastActivityAt =
      typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  _getHudRefs() {
    if (typeof document === "undefined") return null;
    const prev = this._hudRefs;
    const needsFullQuery =
      !prev ||
      (prev.midiPill && !prev.midiPill.isConnected) ||
      (prev.latVal && !prev.latVal.isConnected) ||
      (prev.latPill && !prev.latPill.isConnected);
    if (needsFullQuery) {
      const nextMemPill = document.getElementById("hud-mem-logger");
      if (prev?.memPill !== nextMemPill) {
        this._lastHudState.memText = null;
        this._lastHudState.memState = null;
      }
      this._hudRefs = {
        midiPill: document.getElementById("hud-midi-pill"),
        latVal: document.getElementById("hud-latency-val"),
        latPill: document.getElementById("hud-latency-pill"),
        memPill: nextMemPill,
        soundCockpit: document.getElementById("hud-sound-cockpit"),
        patchLoadBadge: document.getElementById("hud-patch-loading-badge"),
      };
      return this._hudRefs;
    }
    if (!prev.memPill || !prev.memPill.isConnected) {
      const liveMemPill = document.getElementById("hud-mem-logger");
      if (liveMemPill !== prev.memPill) {
        prev.memPill = liveMemPill;
        this._lastHudState.memText = null;
        this._lastHudState.memState = null;
      }
    }
    return prev;
  }

  syncMemoryPill(snapshot = this.telemetry) {
    const t = snapshot;
    if (!t || typeof t.ramMb !== "number") return;
    const refs = this._getHudRefs();
    if (!refs?.memPill) return;
    const last = this._lastHudState;
    const used = Math.round(t.ramMb);
    const budget = Math.round(t.ramBudgetMb || 1024);
    const memText = t.loading
      ? `RAM ${used}MB ⏳`
      : `RAM ${used}/${budget}MB`;
    if (last.memText !== memText) {
      last.memText = memText;
      const memTarget =
        refs.memPill.querySelector?.("#license-mem-readout") || refs.memPill;
      memTarget.textContent = memText;
    }
    const pct = (used / budget) * 100;
    const state = pct > 95 ? "error" : pct > 75 ? "warn" : "good";
    if (last.memState !== state) {
      if (last.memState) refs.memPill.classList.remove(last.memState);
      refs.memPill.classList.add(state);
      last.memState = state;
    }
  }

  /**
   * Event-driven HUD & engine mirror for a single TelemetrySnapshot.
   * Performs strict dirty-checking so identical snapshots produce zero DOM mutations.
   */
  applyTelemetrySnapshot(t) {
    if (!t) return;
    this.telemetry = t;

    const midiDevice = t.midiConnected ? String(t.midiDevice || "USB MIDI") : "";
    if (this._lastTimelineMidiDevice !== null && this._lastTimelineMidiDevice !== midiDevice) {
      recordSessionEvent("midi", midiDevice ? `MIDI connected: ${midiDevice}` : "MIDI disconnected", { device: midiDevice });
    }
    this._lastTimelineMidiDevice = midiDevice;
    const output = typeof t.audioDevice === "string" ? t.audioDevice : "";
    if (this._lastTimelineOutput !== null && this._lastTimelineOutput !== output) {
      recordSessionEvent("audio", `Audio output changed: ${output || "System default"}`, { device: output });
    }
    this._lastTimelineOutput = output;
    const isPatchLoading = Boolean(t.patchLoading ?? t.loading);
    if (this._lastTimelinePatchLoading === true && !isPatchLoading && !t.patchLoadError) {
      recordSessionEvent("patch", "Patch load completed", { patch: t.patchName || "" });
    }
    this._lastTimelinePatchLoading = isPatchLoading;
    const patchError = typeof t.patchLoadError === "string" ? t.patchLoadError : "";
    if (patchError && patchError !== this._lastTimelinePatchError) {
      recordSessionEvent("patch-error", `Patch load failed: ${patchError}`, { error: patchError });
    }
    this._lastTimelinePatchError = patchError;

    if (typeof t.patchLoadError === "string" && t.patchLoadError.length > 0) {
      this.patchLoading = false;
      console.warn(
        "[SoundGig Native Bridge] sg_sync_patch async load failed:",
        t.patchLoadError,
      );
      this._emitControlError("sg_sync_patch", t.patchLoadError);
    }

    // 1. Diff hardware MIDI / engine held-note bitmask -> light up 88-key visual keyboard & Piano Tutor
    const cur = [
      t.heldNotesLo >>> 0,
      t.heldNotesHi >>> 0,
      t.heldNotes2 >>> 0,
      t.heldNotes3 >>> 0,
    ];
    let anyHeld = false;
    for (let w = 0; w < 4; w++) {
      if (cur[w] !== 0) anyHeld = true;
      const diff = (cur[w] ^ this._prevHeld[w]) >>> 0;
      if (diff === 0) continue;
      for (let b = 0; b < 32; b++) {
        if ((diff & (1 << b)) !== 0) {
          const midiNote = w * 32 + b;
          const isDown = (cur[w] & (1 << b)) !== 0;
          // Only mirror notes not already tracked as JS-initiated held notes to avoid double hooks
          const mleRef = this._engineRef;
          if (mleRef && !mleRef.heldNotes?.has(midiNote)) {
            try {
              mleRef.onNoteChangeCallback?.(midiNote, isDown, isDown ? 96 : 0);
            } catch (e) {}
            try {
              mleRef._onHardwareMidiNote?.(midiNote, isDown, isDown ? 96 : 0);
            } catch (e) {}
            if (mleRef._noteHooks) {
              for (const hook of mleRef._noteHooks) {
                try {
                  hook(midiNote, isDown, isDown ? 96 : 0, 0);
                } catch (e) {}
              }
            }
          }
        }
      }
      this._prevHeld[w] = cur[w];
    }

    if (anyHeld || t.midiActivity || t.loading || (t.activeVoices || 0) > 0) {
      this.wakeTelemetry();
    }

    // 2. Mirror hardware Sustain pedal state back to UI sustain LED/button & looper
    if (t.sustainEvent === 0 || t.sustainEvent === 1) {
      const down = t.sustainEvent === 1;
      if (this._engineRef) {
        this._engineRef.sustainPedalActive = down;
        try {
          this._engineRef._onHardwareMidiSustain?.(down);
        } catch (e) {}
        try {
          this._engineRef.onSustainChangeCallback?.(down);
        } catch (e) {}
      }
    }

    // 2b. Smart controller auto-detect + hardware CC / Program Change dispatch (Android & Windows)
    const sink = this._midiControlSink;
    if (sink) {
      const detectedName = t.midiConnected && t.midiDevice ? String(t.midiDevice) : "";
      if (detectedName !== this._lastDetectedMidiDevice) {
        this._lastDetectedMidiDevice = detectedName;
        try {
          sink.onControllerDetected?.(detectedName);
        } catch (e) {}
      }
      if (Array.isArray(t.ccEvents) && t.ccEvents.length > 0) {
        this.wakeTelemetry();
        for (const pair of t.ccEvents) {
          if (Array.isArray(pair) && pair.length >= 2) {
            try {
              sink.handleControlChange?.(0, Number(pair[0]) & 0x7f, Number(pair[1]) & 0x7f);
            } catch (e) {}
          }
        }
      }
      if (typeof t.programChange === "number" && t.programChange >= 0 && t.programChange <= 127) {
        try {
          sink.handleProgramChange?.(t.programChange);
        } catch (e) {}
      }
    }

    // 3. Diff-only updates to cached HUD pills (zero DOM writes when unchanged)
    const refs = this._getHudRefs();
    const last = this._lastHudState;

    const connectedMidi = !!t.midiConnected;
    if (
      last.midiConnected !== connectedMidi &&
      typeof document !== "undefined" &&
      document.documentElement?.classList
    ) {
      document.documentElement.classList.toggle("sg-has-usb-midi", connectedMidi);
    }

    if (refs?.midiPill) {
      const connected = connectedMidi;
      if (last.midiConnected !== connected) {
        last.midiConnected = connected;
        refs.midiPill.classList.toggle("connected", connected);
      }
      const midiTitle = connected
        ? `Native USB MIDI Connected: ${t.midiDevice} (Click to configure)`
        : "No Hardware MIDI Connected — Click to scan/select MIDI device";
      if (last.midiTitle !== midiTitle) {
        last.midiTitle = midiTitle;
        refs.midiPill.title = midiTitle;
      }
      if (t.midiActivity) {
        if (!refs.midiPill.classList.contains("activity")) {
          refs.midiPill.classList.add("activity");
        }
        if (this._midiActivityTimer) clearTimeout(this._midiActivityTimer);
        this._midiActivityTimer = setTimeout(() => {
          this._midiActivityTimer = null;
          refs.midiPill?.classList.remove("activity");
        }, 120);
      }
    }

    if (refs?.latVal && typeof t.latencyMs === "number") {
      const ms = t.latencyMs > 0 ? t.latencyMs.toFixed(1) : "2.7";
      const latText = `${ms}ms`;
      if (last.latText !== latText) {
        last.latText = latText;
        refs.latVal.textContent = latText;
      }
      const warm = t.latencyMs > 18;
      const hot = t.latencyMs > 40;
      if (refs.latPill) {
        if (last.latWarm !== warm) {
          last.latWarm = warm;
          refs.latPill.classList.toggle("latency-warm", warm);
        }
        if (last.latHot !== hot) {
          last.latHot = hot;
          refs.latPill.classList.toggle("latency-hot", hot);
        }
        const isAndroid = Boolean(getAndroidBridge());
        const engineLabel = isAndroid
          ? "Native Rust Oboe"
          : "Native Rust WASAPI";
        const btHint =
          isAndroid && t.latencyMs > 35
            ? " · High latency (check Bluetooth / use wired audio)"
            : "";
        const latTitle = `${engineLabel}: ${t.audioDevice} · ${ms}ms · DSP ${t.renderUs}µs · ${t.activeVoices}/64 voices${btHint} (Click for Audio & MIDI Cockpit)`;
        if (last.latTitle !== latTitle) {
          last.latTitle = latTitle;
          refs.latPill.title = latTitle;
        }
      }
    }

    const isLoading = Boolean(t.patchLoading ?? t.loading);
    this.patchLoading = isLoading;
    if (last.loading !== isLoading) {
      last.loading = isLoading;
      if (refs?.soundCockpit) {
        refs.soundCockpit.classList.toggle("is-loading", isLoading);
      }
      if (refs?.patchLoadBadge) {
        refs.patchLoadBadge.textContent = isLoading ? "LOADING" : "";
        refs.patchLoadBadge.setAttribute("aria-hidden", isLoading ? "false" : "true");
        refs.patchLoadBadge
          .closest?.("#hud-active-rig-chip")
          ?.classList.toggle("is-loading", isLoading);
      }
    }

    this.syncMemoryPill(t);
    this.syncSpeakerReliefForRoute(t.audioRoute);

    for (const cb of this._telemetryListeners) {
      try {
        cb(t);
      } catch (e) {}
    }
  }

  _nextPollIntervalMs() {
    const isAndroid = Boolean(getAndroidBridge());
    const isLearning = Boolean(this._midiControlSink?.isLearningActive?.());
    const now =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    const isActive = now - this._lastActivityAt < 1500;
    return batterySaver.getTelemetryPollMs({ isAndroid, isLearning, isActive });
  }

  startTelemetryLoop(mle) {
    if (!this.enabled || this._pollRunning) return;
    this._engineRef = mle;
    this.bindPerformanceSync();
    this._pollRunning = true;
    this.wakeTelemetry();

    const scheduleNext = () => {
      if (!this._pollRunning) return;
      if (typeof document !== "undefined" && document.hidden) {
        this._pollTimer = null;
        return;
      }
      this._pollTimer = setTimeout(tick, this._nextPollIntervalMs());
    };

    const tick = async () => {
      if (!this._pollRunning) return;
      if (typeof document !== "undefined" && document.hidden) {
        this._pollTimer = null;
        return;
      }
      if (this._pollInFlight) {
        scheduleNext();
        return;
      }
      this._pollInFlight = true;
      try {
        const t = await this._invoke("sg_telemetry");
        if (t) this.applyTelemetrySnapshot(t);
      } finally {
        this._pollInFlight = false;
        scheduleNext();
      }
    };

    if (typeof document !== "undefined" && !this._visibilityHandler) {
      this._visibilityHandler = () => {
        if (!document.hidden && this._pollRunning && !this._pollTimer) {
          this.wakeTelemetry();
          tick();
        }
      };
      document.addEventListener("visibilitychange", this._visibilityHandler);
    }

    tick();
  }

  async listUserBanks() {
    if (!this.enabled) return [];
    const res = await this._invoke("sg_list_user_banks");
    if (Array.isArray(res)) return res;
    return [];
  }

  async pickUserSound() {
    if (!this.enabled) {
      return { ok: false, error: "User SF2/WAV import requires the native app." };
    }
    if (getAndroidBridge()) {
      return new Promise((resolve) => {
        let settled = false;
        /** @param {any} val */
        const finish = (val) => {
          if (settled) return;
          settled = true;
          window.removeEventListener("sg-user-sound-picked", handler);
          resolve(val);
        };
        const handler = (ev) => {
          finish(ev?.detail || { ok: false, cancelled: true });
        };
        window.addEventListener("sg-user-sound-picked", handler);
        this._invoke("sg_pick_user_sound").then((r) => {
          if (!r || r.ok !== true) {
            finish(r || { ok: false, error: "picker_unavailable" });
          }
        });
      });
    }
    const res = await this._invoke("sg_pick_user_sound");
    return res || { ok: false, cancelled: true };
  }

  async importUserSound({
    path,
    kind,
    bank = 0,
    program = 0,
    rootNote = 60,
    name = "",
    keepTemp = false,
  }) {
    if (!this.enabled) {
      return { ok: false, error: "User SF2/WAV import requires the native app." };
    }
    const res = await this._invoke("sg_import_user_sound", {
      path,
      kind,
      bank,
      program,
      rootNote,
      name,
      keepTemp,
    });
    return res || { ok: false, error: "import_failed" };
  }

  async setCueRouting({
    splitMonoCue = false,
    clickEnabled = false,
    clickBpm = 120,
    clickGain = 0.5,
  } = {}) {
    if (!this.enabled) return null;
    const bpm = Number.isFinite(Number(clickBpm))
      ? Math.max(40, Math.min(240, Number(clickBpm)))
      : 120;
    const gain = Number.isFinite(Number(clickGain))
      ? Math.max(0, Math.min(1, Number(clickGain)))
      : 0.5;
    return this._invoke("sg_set_cue_routing", {
      splitMonoCue: Boolean(splitMonoCue),
      clickEnabled: Boolean(clickEnabled),
      clickBpm: bpm,
      clickGain: gain,
    });
  }

  async setOrientationMode(mode = "landscape") {
    if (!getAndroidBridge()) return null;
    const normalized = mode === "auto" ? "auto" : "landscape";
    return this._invoke("sg_set_orientation_mode", { mode: normalized });
  }

  async getSoundbankStatus() {
    if (!getAndroidBridge()) return null;
    return this._invoke("sg_soundbank_status");
  }

  async downloadSoundbankPack({ packId, url, sha256 = "", repair = false }) {
    if (!getAndroidBridge()) {
      return { ok: false, error: "android_only" };
    }
    return this._invoke("sg_download_soundbank_pack", {
      packId,
      url,
      sha256,
      repair: !!repair,
    });
  }

  async syncServerStart() {
    if (!this.enabled) return { ok: false, error: "native_sync_unavailable" };
    return this._invoke("sg_sync_server_start");
  }

  async syncServerStop() {
    if (!this.enabled) return { ok: false, error: "native_sync_unavailable" };
    return this._invoke("sg_sync_server_stop");
  }

  async syncServerStatus() {
    if (!this.enabled) return { ok: false, error: "native_sync_unavailable" };
    return this._invoke("sg_sync_server_status");
  }

  async syncServerSetBackup(backup) {
    if (!this.enabled || typeof backup !== "string") return { ok: false, error: "backup_unavailable" };
    return this._invoke("sg_sync_server_set_backup", { backup });
  }

  async syncServerTakePending() {
    if (!this.enabled) return { ok: false, error: "native_sync_unavailable" };
    return this._invoke("sg_sync_server_take_pending");
  }

  async syncPeerPair(url, pin) {
    if (!this.enabled) return { ok: false, error: "native_sync_unavailable" };
    return this._invoke("sg_sync_peer_pair", { url: String(url || ""), pin: String(pin || "") });
  }

  async syncPeerFetch(url, token) {
    if (!this.enabled) return { ok: false, error: "native_sync_unavailable" };
    return this._invoke("sg_sync_peer_fetch", { url: String(url || ""), token: String(token || "") });
  }

  async syncPeerSend(url, token, backup) {
    if (!this.enabled || typeof backup !== "string") return { ok: false, error: "backup_unavailable" };
    return this._invoke("sg_sync_peer_send", { url: String(url || ""), token: String(token || ""), backup });
  }

  /**
   * @param {{ provider: string, apiKey: string, model: string, prompt: string, maxTokens?: number, temperature?: number }} params
   */
  async aiChatCompletion({
    provider,
    apiKey,
    model,
    prompt,
    maxTokens = 1600,
    temperature = 0.15,
  }) {
    if (!this.enabled) return { ok: false, error: "native_ai_proxy_unavailable" };
    return this._invoke("sg_ai_chat_completion", {
      provider: String(provider || ""),
      apiKey: String(apiKey || ""),
      model: String(model || ""),
      prompt: String(prompt || ""),
      maxTokens: Number(maxTokens) || 1600,
      temperature: Number.isFinite(temperature) ? temperature : 0.15,
    });
  }

  async deleteUserBank(id) {
    if (!this.enabled || !id) return { ok: false };
    const res = await this._invoke("sg_delete_user_bank", { id });
    return res || { ok: false };
  }

  stopTelemetryLoop() {
    this._pollRunning = false;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._midiActivityTimer) {
      clearTimeout(this._midiActivityTimer);
      this._midiActivityTimer = null;
    }
    if (typeof document !== "undefined" && this._visibilityHandler) {
      document.removeEventListener("visibilitychange", this._visibilityHandler);
      this._visibilityHandler = null;
    }
  }
}

export const rustBridge = new RustNativeBridge();
if (typeof window !== "undefined") {
  /** @type {SoundGigWindow} */ (window).rustBridge = rustBridge;
}
