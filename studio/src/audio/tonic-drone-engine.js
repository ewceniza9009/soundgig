/**
 * Tonic Drone Engine
 * A dedicated virtual analog engine that plays an infinite ambient drone.
 * Isolated from the main synth engine so it persists across patch changes.
 */

import { audioCore } from "./audio-core.js";
import { rustBridge } from "./rust-native-bridge.js";

const CANONICAL_TONIC_KEYS = [
  "C",
  "C#",
  "D",
  "Eb",
  "E",
  "F",
  "F#",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
];

const ENHARMONIC_TONIC_MAP = {
  Cb: "B",
  Db: "C#",
  "D#": "Eb",
  Fb: "E",
  "E#": "F",
  Gb: "F#",
  "G#": "Ab",
  "A#": "Bb",
  "B#": "C",
};

/**
 * Parse a free-form musical key label (e.g. "G", "Em", "F#m", "Db major", "Bb min")
 * into one of the 12 canonical Tonic Pad keys, or null if unrecognized.
 * @param {unknown} rawKey
 * @returns {string | null}
 */
export function parseTonicRootKey(rawKey) {
  if (typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^([A-Ga-g])\s*([#♯b♭])?/);
  if (!match) return null;
  const letter = match[1].toUpperCase();
  const accRaw = match[2] || "";
  const acc = accRaw === "♯" ? "#" : accRaw === "♭" ? "b" : accRaw;
  const candidate = `${letter}${acc}`;
  const normalized = ENHARMONIC_TONIC_MAP[candidate] || candidate;
  return CANONICAL_TONIC_KEYS.includes(normalized) ? normalized : null;
}

export const DRONE_SOUND_PROFILES = {
  // --- Flagship Aura Stage Profiles ---
  sympad: {
    id: "sympad",
    name: "SymPad (Velvet Swell)",
    shortName: "SymPad",
    description: "Deep analog ocean of warmth with detuned harmonic bloom",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.32, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(450, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.12;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 320;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq / 2, freq, freq * 1.501, freq * 2.002];
      const types = ["sine", "sawtooth", "triangle", "sine"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 1.6 - 0.8);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  limen: {
    id: "limen",
    name: "Limen (Fantasia Shimmer)",
    shortName: "Limen",
    description: "Crystalline octave halo with airy cathedral sparkle",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.25, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1550, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.16;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 480;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq, freq * 2.003, freq * 3.002, freq / 2];
      const types = ["triangle", "sawtooth", "sine", "sine"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 2.0 - 1.0);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  vela: {
    id: "vela",
    name: "Vela (Slow Strings)",
    shortName: "Vela",
    description: "Cinematic ensemble of cellos and violins bowing softly",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.28, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(680, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.22;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq / 2, freq, freq * 1.004, freq * 2];
      const types = ["sawtooth", "sawtooth", "triangle", "sawtooth"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 1.4 - 0.7);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  arco: {
    id: "arco",
    name: "Arco (Breathy Choir Air)",
    shortName: "Arco",
    description: "Ethereal vocal cloud singing soft intimate worship harmonies",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.24, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(920, now);
      filter.Q.value = 0.9;

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.14;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 400;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq, freq * 1.5, freq * 2, freq * 4];
      const oscs = freqs.map((f) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = f + (Math.random() * 0.9 - 0.45);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },

  // --- Signature Blends ---
  sympad_limen: {
    id: "sympad_limen",
    name: "SymPad + Limen (Warm Shimmer)",
    shortName: "Sym+Limen",
    description: "Deep analog warmth layered with high celestial shimmer",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.3, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(950, now);

      const freqs = [freq / 2, freq, freq * 2.002, freq * 3.001];
      const types = ["sawtooth", "sine", "triangle", "sine"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 1.8 - 0.9);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo: null };
    },
  },
  cello_vela: {
    id: "cello_vela",
    name: "Solo Cello + Vela (Acoustic Swell)",
    shortName: "Cello+Vela",
    description: "Rich low-end wooden cello presence with bowed string ensemble",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.28, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(520, now);

      const freqs = [freq / 2, freq * 0.998, freq * 1.498, freq * 2];
      const types = ["sawtooth", "triangle", "sawtooth", "triangle"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f;
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo: null };
    },
  },
  calliope_arco: {
    id: "calliope_arco",
    name: "Synth Calliope + Arco",
    shortName: "Calliope+Arco",
    description: "Vintage whistle flute layered with singing vocal air",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.25, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(800, now);
      filter.Q.value = 1.2;

      const freqs = [freq, freq * 1.5, freq * 2.003, freq * 4];
      const types = ["sine", "triangle", "sine", "triangle"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 0.8 - 0.4);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo: null };
    },
  },

  // --- Legacy Preserved Keys & Aliases ---
  warm: {
    id: "warm",
    name: "Warm Analog",
    shortName: "Warm",
    description: "Classic smooth worship pad with warm analog filter sweep",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.3, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(420, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.1;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 280;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq / 2, freq, freq * 1.501];
      const types = ["sine", "sawtooth", "triangle"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 1.8 - 0.9);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  shimmer: {
    id: "shimmer",
    name: "Celestial Shimmer",
    shortName: "Shimmer",
    description: "Bright octave sparkle with gentle airy sweep",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.24, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1400, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.18;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 450;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq, freq * 2.003, freq * 3.002, freq / 2];
      const types = ["triangle", "sawtooth", "sine", "sine"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 2.2 - 1.1);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  sub: {
    id: "sub",
    name: "Deep Foundation",
    shortName: "Deep Sub",
    description: "Dark, weighty sub-bass anchor for piano & guitars",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.35, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(240, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.05;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 60;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq / 2, (freq / 2) * 1.002, freq];
      const types = ["sine", "sine", "triangle"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f;
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  air: {
    id: "air",
    name: "Air Glass Pad",
    shortName: "Air Glass",
    description: "Whispering acoustic glass tone with soft harmonics",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.22, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(800, now);
      filter.Q.value = 0.8;

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.12;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 350;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq, freq * 1.5, freq * 2, freq * 4];
      const oscs = freqs.map((f) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = f + (Math.random() * 0.8 - 0.4);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
  cathedral: {
    id: "cathedral",
    name: "Cathedral Organ",
    shortName: "Organ",
    description: "Rich pipe organ harmonic drawbar foundation",
    createVoice: (ctx, freq, destGain, crossfadeSec) => {
      const now = ctx.currentTime;
      const droneVoice = ctx.createGain();
      droneVoice.gain.setValueAtTime(0, now);
      droneVoice.gain.linearRampToValueAtTime(0.26, now + crossfadeSec);

      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(850, now);

      const lfo = ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 1.2;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 80;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start();

      const freqs = [freq / 2, freq, freq * 2, freq * 3];
      const types = ["sine", "triangle", "sine", "triangle"];
      const oscs = freqs.map((f, i) => {
        const osc = ctx.createOscillator();
        osc.type = types[i];
        osc.frequency.value = f + (Math.random() * 0.6 - 0.3);
        osc.connect(filter);
        osc.start();
        return osc;
      });

      filter.connect(droneVoice);
      droneVoice.connect(destGain);
      return { gain: droneVoice, oscs, filter, lfo };
    },
  },
};

export class TonicDroneEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.voices = []; // Array of active oscillator nodes
    this.activeKey = null;
    this.preparedKey = null;
    this.volume = 0.5;
    this.tone = 0.5;
    this.toneFilter = null;
    this.listeners = new Set();
    let savedProfile = "sympad";
    try {
      savedProfile = localStorage.getItem("soundgig_drone_profile") || "sympad";
    } catch (e) {}
    this.currentProfile = DRONE_SOUND_PROFILES[savedProfile] ? savedProfile : "sympad";

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("soundgig:panic", () => {
        this.stopDrone({ fadeSec: 0.08 });
      });
    }
  }

  addChangeListener(cb) {
    if (typeof cb === "function") this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  removeChangeListener(cb) {
    this.listeners.delete(cb);
  }

  notifyChange() {
    for (const cb of this.listeners) {
      try {
        cb({
          activeKey: this.activeKey,
          currentProfile: this.currentProfile,
          volume: this.volume,
          tone: this.tone,
        });
      } catch (e) {}
    }
  }

  init() {
    this.ctx = audioCore.ctx;
    if (!this.ctx) return;
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.volume;

    this.toneFilter = this.ctx.createBiquadFilter();
    this.toneFilter.type = "lowpass";
    const minF = 200;
    const maxF = 9500;
    const initFreq = minF * Math.pow(maxF / minF, this.tone);
    this.toneFilter.frequency.setValueAtTime(initFreq, this.ctx.currentTime);
    this.masterGain.connect(this.toneFilter);

    // Connect tone filter directly to the master output (or FX input) so it's not affected by patch volume
    const dest =
      (audioCore.fxRack && audioCore.fxRack.presetTrimNode) ||
      audioCore.masterGain ||
      this.ctx.destination;
    if (dest) {
      this.toneFilter.connect(dest);
    }
  }

  setTone(val) {
    this.tone = Math.max(0, Math.min(1, val));
    if (rustBridge.enabled) {
      rustBridge.syncDrone(this);
      this.notifyChange();
      return;
    }
    if (this.toneFilter && this.ctx) {
      const minF = 200;
      const maxF = 9500;
      const freq = minF * Math.pow(maxF / minF, this.tone);
      this.toneFilter.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.05);
    }
    this.notifyChange();
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, val));
    if (rustBridge.enabled) {
      rustBridge.syncDrone(this);
      this.notifyChange();
      return;
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
    this.notifyChange();
  }

  setProfile(profileId, { crossfade = true } = {}) {
    if (!DRONE_SOUND_PROFILES[profileId]) return;
    this.currentProfile = profileId;
    try {
      localStorage.setItem("soundgig_drone_profile", profileId);
    } catch (e) {}

    if (rustBridge.enabled) {
      rustBridge.syncDrone(this);
      this.notifyChange();
      return;
    }

    // If a drone is active, smoothly crossfade into the new sound profile on that key!
    if (this.activeKey && crossfade) {
      this.playDrone(this.activeKey, { crossfadeSec: 1.4, forceRetrigger: true });
    } else {
      this.notifyChange();
    }
  }

  _disposeVoice(voice) {
    if (!voice) return;
    try {
      if (Array.isArray(voice.oscs)) {
        voice.oscs.forEach((osc) => {
          try { osc.stop(); } catch (e) {}
          try { osc.disconnect(); } catch (e) {}
        });
      }
      if (voice.lfo) {
        try { voice.lfo.stop(); } catch (e) {}
        try { voice.lfo.disconnect(); } catch (e) {}
      }
      if (voice.filter) {
        try { voice.filter.disconnect(); } catch (e) {}
      }
      if (voice.gain) {
        try { voice.gain.disconnect(); } catch (e) {}
      }
    } catch (e) {}
  }

  /**
   * Align the Tonic Pad root key with a Setlist song's key.
   * When a drone is already playing, smoothly crossfade to the new key;
   * otherwise remember it as `preparedKey` so the next DRONE tap starts on it.
   * @param {unknown} rawKey
   * @returns {string | null}
   */
  syncToSongKey(rawKey) {
    const root = parseTonicRootKey(rawKey);
    if (!root) return null;
    this.preparedKey = root;
    if (this.activeKey && this.activeKey !== root) {
      this.playDrone(root, { crossfadeSec: 1.6, forceRetrigger: true });
    } else {
      this.notifyChange();
    }
    return root;
  }

  playDrone(noteName, { crossfadeSec = 1.6, forceRetrigger = false } = {}) {
    if (rustBridge.enabled) {
      if (this.activeKey === noteName && !forceRetrigger) {
        this.stopDrone({ fadeSec: 1.5 });
        return;
      }
      this.activeKey = noteName;
      rustBridge.syncDrone(this);
      this.notifyChange();
      return;
    }
    if (!this.ctx) this.init();
    if (!this.ctx) return;

    // If playing the same note and not forcing retrigger, toggle off
    if (this.activeKey === noteName && !forceRetrigger) {
      this.stopDrone({ fadeSec: 1.5 });
      return;
    }

    const now = this.ctx.currentTime;

    // Gracefully crossfade old voices out
    if (this.voices.length > 0) {
      this.voices.forEach((voice) => {
        try {
          voice.gain.gain.cancelScheduledValues(now);
          voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
          voice.gain.gain.linearRampToValueAtTime(0, now + crossfadeSec);
          setTimeout(() => {
            this._disposeVoice(voice);
          }, (crossfadeSec + 0.5) * 1000);
        } catch (e) {}
      });
      this.voices = [];
    }

    this.activeKey = noteName;
    const freq = this.getFrequency(noteName);

    const profile =
      DRONE_SOUND_PROFILES[this.currentProfile] || DRONE_SOUND_PROFILES.warm;
    const voice = profile.createVoice(
      this.ctx,
      freq,
      this.masterGain,
      crossfadeSec,
    );
    this.voices = [voice];
    this.notifyChange();
  }

  stopDrone({ fadeSec = 2.0 } = {}) {
    if (rustBridge.enabled) {
      this.activeKey = null;
      rustBridge.syncDrone(this);
      this.notifyChange();
      return;
    }
    if (this.voices.length === 0) {
      const hadKey = this.activeKey !== null;
      this.activeKey = null;
      if (hadKey) this.notifyChange();
      return;
    }

    const now = this.ctx ? this.ctx.currentTime : 0;
    this.voices.forEach(voice => {
      try {
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
        voice.gain.gain.linearRampToValueAtTime(0, now + fadeSec);

        setTimeout(() => {
          this._disposeVoice(voice);
        }, (fadeSec + 0.5) * 1000);
      } catch (e) {}
    });

    this.voices = [];
    this.activeKey = null;
    this.notifyChange();
  }

  getFrequency(noteName) {
    // Map standard drone keys to frequencies (C2 octave)
    const map = {
      "C": 65.41,
      "C#": 69.30,
      "D": 73.42,
      "Eb": 77.78,
      "E": 82.41,
      "F": 87.31,
      "F#": 92.50,
      "G": 98.00,
      "Ab": 103.83,
      "A": 110.00,
      "Bb": 116.54,
      "B": 123.47
    };
    return map[noteName] || 65.41;
  }
}

export const tonicDroneEngine = new TonicDroneEngine();
if (typeof window !== "undefined") {
  window.tonicDroneEngine = tonicDroneEngine;
}
