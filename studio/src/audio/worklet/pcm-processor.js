/**
 * WILSONIX MIDIKEY Elite - PCM Sample Playback AudioWorkletProcessor
 * Runs on the dedicated high-priority Web Audio render thread.
 * Eliminates main-thread jank by handling all voice allocation, gain envelopes,
 * sample-accurate playback, and voice stealing on the audio thread.
 *
 * Architecture mirrors synth-processor.js but reads decoded Float32Array sample
 * data instead of generating oscillator waveforms.
 */

const MAX_VOICES = 128;
const PI = Math.PI;

class PcmWorkletVoice {
  constructor(sampleRate = 44100, processor = null) {
    this.sampleRate = sampleRate;
    this.processor = processor;
    this.active = false;
    this.midiNote = 0;
    this.velocity = 0;
    this.gain = 0;
    this.instId = 0;
    this.layerIndex = -1;

    // Sample playback state
    this.sampleBuffer = null; // Float32Array (mono or interleaved L/R)
    this.sampleBufferL = null; // Float32Array (left channel)
    this.sampleBufferR = null; // Float32Array (right channel)
    this.isStereo = false;
    this.playbackPosition = 0; // fractional sample position
    this.basePlaybackRate = 1.0;
    this.playbackRate = 1.0; // pitch ratio (e.g. 1 semitone up = 2^(1/12))
    this.startTime = 0;
    this.maxLife = 8.0; // seconds

    // Looping
    this.isLoopable = false;
    this.loopStart = 0;
    this.loopEnd = 0;

    // Envelope: 0=idle, 1=attack, 2=decay, 3=sustain, 4=release
    this.envStage = 0;
    this.envLevel = 0.0;
    this.attackTime = 0.003;
    this.decayTime = 0.25;
    this.sustainLevel = 0.65;
    this.releaseTime = 0.15;

    // Pedal
    this.pedalHeld = false;
    this.sustainStartTime = 0;
    this.sustainDecayRate = 0;

    // 2-Pole 12dB/oct Cytomic State Variable Filter (SVF) + TVF transient envelope
    this.baseCutoff = 0.5;
    this.filterCutoff = 0.5; // normalized 0-1
    this.filterEnv = 0.0;
    this.filterPrevL = 0;
    this.filterPrevR = 0;
    this.ic1eqL = 0;
    this.ic2eqL = 0;
    this.ic1eqR = 0;
    this.ic2eqR = 0;

    // Delay frames for scheduled notes (demo songs / lookahead sequences)
    this.delayFrames = 0;
    this.releaseDelayFrames = 0;

    // Trim (heldNotes map key for steal logic)
    this.held = false;

    // Zero-latency click-free microfade: when a voice is stolen while audibly sounding,
    // the previous signal smoothly fades to zero over ~2ms while the new note attacks
    // immediately with 0.00ms latency.
    this.stealFadeL = 0;
    this.stealFadeR = 0;
    this.stealFadeFrames = 0;
    this.stealFadeStep = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;

    this.pendingReuse = null;
    this.releaseStartTime = 0;

    this.forceStop();
  }

  noteOn(instId, midiNote, velocity, gain, layerIndex, sampleBufferL, sampleBufferR,
    playbackRate, isLoopable, loopStart, loopEnd, attackTime, decayTime, sustainLevel,
    releaseTime, filterCutoff, maxLife, delaySec = 0) {
    this.active = true;
    this.pendingReuse = null;
    this.instId = instId;
    this.midiNote = midiNote;
    this.velocity = velocity;
    this.gain = gain;
    this.layerIndex = layerIndex;
    this.sampleBufferL = sampleBufferL;
    this.sampleBufferR = sampleBufferR;
    this.isStereo = !!(sampleBufferR);
    this.playbackPosition = 0;
    this.basePlaybackRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1.0;
    const bendRatio = this.processor ? this.processor.pitchBendRatio : 1.0;
    this.playbackRate = this.basePlaybackRate * bendRatio;
    this.startTime = 0;
    this.maxLife = maxLife || 8.0;
    this.isLoopable = !!isLoopable;
    this.loopStart = (loopStart || 0) * this.sampleRate;
    this.loopEnd = (loopEnd || 0) * this.sampleRate;
    this.envStage = 1;
    this.envLevel = 0.0;
    this.attackTime = attackTime || 0.003;
    this.decayTime = decayTime || 0.25;
    this.sustainLevel = sustainLevel || 0.65;
    this.releaseTime = releaseTime || 0.15;
    this.baseCutoff = filterCutoff || 0.5;
    const modBoost = this.processor ? this.processor.modWheelAmount * 0.40 : 0.0;
    this.filterCutoff = Math.min(1.0, this.baseCutoff + modBoost);
    // TVF hammer/bow transient brightness boost on attack for percussive & expressive instruments
    this.filterEnv = (this.attackTime < 0.05 && velocity > 0.35) ? (velocity - 0.35) * 0.38 : 0.0;
    this.filterPrevL = 0;
    this.filterPrevR = 0;
    this.ic1eqL = 0;
    this.ic2eqL = 0;
    this.ic1eqR = 0;
    this.ic2eqR = 0;
    this.pedalHeld = false;
    this.sostenutoHeld = false;
    this.held = true;
    this.delayFrames = Number.isFinite(delaySec) && delaySec > 0 ? Math.round(delaySec * this.sampleRate) : 0;
  }

  noteOff(pedal, currentTime = 0) {
    if (!this.active || this.envStage === 0) return;
    if (pedal || this.sostenutoHeld) {
      this.pedalHeld = true;
      this.held = false;
      this.sustainStartTime = currentTime;
    } else {
      this.envStage = 4;
      this.held = false;
      this.releaseStartTime = currentTime;
    }
  }

  fastRelease(fadeSec = 0.045) {
    if (!this.active || this.envStage === 0) return;
    this.held = false;
    this.pedalHeld = false;
    this.sostenutoHeld = false;
    this.envStage = 4;
    this.releaseTime = Math.min(this.releaseTime, fadeSec);
    this.releaseStartTime = this.processor ? this.processor.currentTime : 0;
  }

  forceStop() {
    this.active = false;
    this.delayFrames = 0;
    this.releaseDelayFrames = 0;
    this.envStage = 0;
    this.envLevel = 0;
    this.filterEnv = 0;
    this.held = false;
    this.pedalHeld = false;
    this.sostenutoHeld = false;
    this.releaseStartTime = 0;
    this.pendingReuse = null;
    this.sustainStartTime = 0;
    this.sampleBufferL = null;
    this.sampleBufferR = null;
    this.filterPrevL = 0;
    this.filterPrevR = 0;
    this.ic1eqL = 0;
    this.ic2eqL = 0;
    this.ic1eqR = 0;
    this.ic2eqR = 0;
    this.stealFadeL = 0;
    this.stealFadeR = 0;
    this.stealFadeFrames = 0;
    this.stealFadeStep = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;
  }

  readSample(position) {
    if (!this.sampleBufferL || !Number.isFinite(position)) return 0;
    const buf = this.sampleBufferL;
    const len = buf.length;
    const idx = position | 0;
    if (idx >= len || idx < 0) return 0;

    const y1 = buf[idx];
    if (idx === len - 1) return y1;

    const frac = position - idx;
    const y2 = buf[idx + 1];
    let y0, y3;
    if (this.isLoopable && this.loopEnd > this.loopStart) {
      const lStart = this.loopStart | 0;
      const lEnd = this.loopEnd | 0;
      if (idx >= lStart) {
        y0 = idx > lStart ? buf[idx - 1] : (lEnd > lStart && lEnd <= len ? buf[lEnd - 1] : y1);
        y3 = (idx + 2 < lEnd && idx + 2 < len) ? buf[idx + 2] : (lStart < len ? buf[lStart] : y2);
      } else {
        y0 = idx > 0 ? buf[idx - 1] : y1;
        y3 = (idx + 2 < len) ? buf[idx + 2] : y2;
      }
    } else {
      y0 = idx > 0 ? buf[idx - 1] : y1;
      y3 = (idx + 2 < len) ? buf[idx + 2] : y2;
    }

    const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const a2 = -0.5 * y0 + 0.5 * y2;
    const a3 = y1;

    const s = ((a0 * frac + a1) * frac + a2) * frac + a3;
    return Number.isFinite(s) ? s : y1;
  }

  readSampleR(position) {
    if (!this.isStereo || !this.sampleBufferR) return this.readSample(position);
    if (!Number.isFinite(position)) return 0;
    const buf = this.sampleBufferR;
    const len = buf.length;
    const idx = position | 0;
    if (idx >= len || idx < 0) return 0;

    const y1 = buf[idx];
    if (idx === len - 1) return y1;

    const frac = position - idx;
    const y2 = buf[idx + 1];
    let y0, y3;
    if (this.isLoopable && this.loopEnd > this.loopStart) {
      const lStart = this.loopStart | 0;
      const lEnd = this.loopEnd | 0;
      if (idx >= lStart) {
        y0 = idx > lStart ? buf[idx - 1] : (lEnd > lStart && lEnd <= len ? buf[lEnd - 1] : y1);
        y3 = (idx + 2 < lEnd && idx + 2 < len) ? buf[idx + 2] : (lStart < len ? buf[lStart] : y2);
      } else {
        y0 = idx > 0 ? buf[idx - 1] : y1;
        y3 = (idx + 2 < len) ? buf[idx + 2] : y2;
      }
    } else {
      y0 = idx > 0 ? buf[idx - 1] : y1;
      y3 = (idx + 2 < len) ? buf[idx + 2] : y2;
    }

    const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
    const a1 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const a2 = -0.5 * y0 + 0.5 * y2;
    const a3 = y1;

    const s = ((a0 * frac + a1) * frac + a2) * frac + a3;
    return Number.isFinite(s) ? s : y1;
  }
}

class WilsonixPcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sampleRate = globalThis.sampleRate || 48000;
    this.invSampleRate = 1.0 / this.sampleRate;

    this.pitchBendRatio = 1.0;
    this.modWheelAmount = 0.0;
    this.expressionAmount = 1.0;

    this.voices = [];
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices.push(new PcmWorkletVoice(this.sampleRate, this));
    }

    // Shared RingBuffer reader setup (same pattern as synth-processor.js)
    const sharedBuffer = options?.processorOptions?.sharedBuffer;
    this.hasSAB = !!(sharedBuffer && typeof SharedArrayBuffer !== "undefined" && sharedBuffer instanceof SharedArrayBuffer);
    if (this.hasSAB) {
      this.header = new Int32Array(sharedBuffer, 0, 2);
      this.payload = new Float32Array(sharedBuffer, 8, 256 * 4);
    }

    this.currentTime = 0;

    // Sample buffer catalog: instId -> Map<anchorMidi, {L: Float32Array, R: Float32Array|null}>
    this.bufferCatalog = new Map();

    // Held notes tracking for voice stealing
    this.heldNotes = new Set();

    // Sustain pedal & voice duration state (configured via Latency/Performance modal)
    this.pedalDown = false;
    this.sostenutoDown = false;
    this.softPedalDown = false;
    this.sustainHoldSec = 7.0;
    this.sustainDecayTau = 2.4;
    this.heldNoteSec = 15.0;

    // Poly scale (single-instrument; exact original law)
    this.polyScale = 1.0;
    // Combi-layer trim: a 4-layer stack multiplies the voice count, so the
    // 1/sqrt(N) law ducks a combi far below single-instrument level. Floor it
    // for combi layer voices only; single instruments keep the original law.
    this.polyScaleCombi = 1.0;

    // Active polyphony ceiling (syncs with performance settings / device tier)
    this.polyphonyCap = 64;

    this.reusableEvent = { status: 0, note: 0, velocity: 0, time: 0 };

    this.port.onmessage = e => {
      // Armored dispatch: one bad message must never take down the audio-thread
      // message handling (that would silently mute everything after it).
      try {
        this.handleMessage(e.data);
      } catch (err) {
        try { console.error("[PCM-processor] message error:", err); } catch (_) {}
      }
    };
  }

  handleMessage(data) {
    if (!data) return;
    switch (data.type) {
      case "midi":
        this.processMidiEvent(data.status, data.note, data.velocity);
        break;
      case "noteOn":
        this.handleNoteOn(data);
        break;
      case "noteOff":
        this.handleNoteOff(data);
        break;
      case "fastNoteOff":
        this.handleFastNoteOff(data);
        break;
      case "polyphonyCap":
        if (Number.isFinite(data.cap)) {
          this.polyphonyCap = Math.max(16, Math.min(MAX_VOICES, data.cap | 0));
        }
        break;
      case "loadBuffer":
        this.handleLoadBuffer(data);
        break;
      case "sustainSettings":
        if (Number.isFinite(data.sustainHoldSec)) {
          this.sustainHoldSec = Math.max(2.0, Math.min(60.0, data.sustainHoldSec));
        }
        if (Number.isFinite(data.sustainDecayTau)) {
          this.sustainDecayTau = Math.max(0.5, Math.min(15.0, data.sustainDecayTau));
        }
        if (Number.isFinite(data.heldNoteSec)) {
          this.heldNoteSec = Math.max(2.0, Math.min(60.0, data.heldNoteSec));
        }
        break;
      case "sustain":
        this.pedalDown = !!data.down;
        if (!data.down) {
          // Stagger pedal release: spread release across ~4ms to prevent mass
          // transient that causes limiter breathing (buzzing/hissing)
          let delay = 0;
          for (let i = 0; i < MAX_VOICES; i++) {
            const v = this.voices[i];
            if (v.active && v.pedalHeld) {
              v.pedalHeld = false;
              v.held = false;
              // Clean damper pedal release: smoothly release acoustic resonance in ~140ms
              // so previous chord does NOT bleed and stack on top of the next chord!
              v.releaseTime = Math.min(v.releaseTime, 0.14);
              v.envLevel *= Math.max(0.01, 1.0 - delay * 0.003);
              v.envStage = 4;
              delay++;
            }
          }
        }
        break;
      case "allNotesOff":
        for (let i = 0; i < MAX_VOICES; i++) {
          this.voices[i].forceStop();
        }
        this.heldNotes.clear();
        break;
      case "dropInstrument":
        if (this.bufferCatalog && data.instId) {
          this.bufferCatalog.delete(data.instId);
        }
        break;
      case "pitchBend": {
        const semi = Number.isFinite(data.semitones) ? data.semitones : 0;
        this.pitchBendRatio = Math.pow(2, semi / 12);
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          if (v.active) {
            v.playbackRate = v.basePlaybackRate * this.pitchBendRatio;
          }
        }
        break;
      }
      case "modWheel": {
        const amt = Number.isFinite(data.amount) ? Math.max(0, Math.min(1.0, data.amount)) : 0;
        this.modWheelAmount = amt;
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          if (v.active) {
            v.filterCutoff = Math.min(1.0, v.baseCutoff + this.modWheelAmount * 0.40);
          }
        }
        break;
      }
      case "expression": {
        const amt = Number.isFinite(data.amount) ? Math.max(0, Math.min(1.0, data.amount)) : 1.0;
        this.expressionAmount = amt;
        break;
      }
      case "noteExpression": {
        const midiNote = data.midiNote;
        const yNorm = Math.max(0.05, Math.min(1.0, Number.isFinite(data.relativeY) ? data.relativeY : 0.5));
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          if (v.active && v.midiNote === midiNote) {
            v.filterCutoff = Math.min(1.0, Math.max(0.08, v.baseCutoff * (0.55 + yNorm * 0.75)));
          }
        }
        break;
      }
      case "sostenuto": {
        const down = !!data.down;
        this.sostenutoDown = down;
        if (down) {
          for (let i = 0; i < MAX_VOICES; i++) {
            const v = this.voices[i];
            if (v.active && v.held) {
              v.sostenutoHeld = true;
            }
          }
        } else {
          let delay = 0;
          for (let i = 0; i < MAX_VOICES; i++) {
            const v = this.voices[i];
            if (v.active && v.sostenutoHeld) {
              v.sostenutoHeld = false;
              if (!v.held && !this.pedalDown) {
                v.pedalHeld = false;
                v.releaseTime = Math.min(v.releaseTime, 0.14);
                v.envLevel *= Math.max(0.01, 1.0 - delay * 0.003);
                v.envStage = 4;
                delay++;
              }
            }
          }
        }
        break;
      }
      case "softPedal": {
        this.softPedalDown = !!data.down;
        break;
      }
    }
  }

  handleLoadBuffer(data) {
    const { instId, anchorMidi, bufferL, bufferR } = data;
    if (!this.bufferCatalog.has(instId)) {
      this.bufferCatalog.set(instId, new Map());
    }
    this.bufferCatalog.get(instId).set(anchorMidi, { L: bufferL, R: bufferR || null });
  }

  handleNoteOn(data) {
    const {
      instId, midiNote, velocity, gain, layerIndex,
      anchorMidi, playbackRate, isLoopable, loopStart, loopEnd,
      attackTime, decayTime, sustainLevel, releaseTime,
      filterCutoff, maxLife, delaySec,
    } = data;

    // Look up sample buffer
    const instMap = this.bufferCatalog.get(instId);
    if (!instMap) return;
    const bufEntry = instMap.get(anchorMidi);
    if (!bufEntry || !bufEntry.L) return;

    this.heldNotes.add(midiNote);

    const maxV = this.polyphonyCap || MAX_VOICES;

    // Re-trigger: if same note+layer already active, release old voice cleanly and swiftly
    for (let i = 0; i < maxV; i++) {
      const v = this.voices[i];
      if (v.active && v.midiNote === midiNote && v.layerIndex === layerIndex && v.instId === instId) {
        v.fastRelease(0.025);
      }
    }

    // When a new note/chord strikes on lead (layerIndex === 0 or undefined/null):
    // crossfade away any lingering released background accompaniment voices from previous chords
    // so chords do not stack or clash harmonically, UNLESS held by sustain or sostenuto pedal.
    if (layerIndex === 0 || layerIndex === undefined || layerIndex === null) {
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        if (v.active && typeof v.layerIndex === "number" && v.layerIndex > 0 && !v.held && !v.pedalHeld && !v.sostenutoHeld) {
          v.fastRelease(0.12);
        }
      }
    }

    // Combi background accompaniment layers (layerIndex > 0: strings, pads, ambience):
    // Allow up to 10 simultaneous voices per background layer (full two-handed chords)
    // and only release the single oldest non-held voice when exceeded.
    if (typeof layerIndex === "number" && layerIndex > 0) {
      let bgCount = 0;
      let oldestBg = null;
      let oldestBgTime = Infinity;
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        if (v.active && v.layerIndex === layerIndex) {
          bgCount++;
          if (!v.held && (v.startTime || 0) < oldestBgTime) {
            oldestBg = v;
            oldestBgTime = v.startTime || 0;
          }
        }
      }
      if (bgCount >= 10 && oldestBg) {
        oldestBg.fastRelease(0.18);
      }
    }

    // Allocate voice:
    // 1. Inactive voice
    let voice = null;
    for (let i = 0; i < maxV; i++) {
      const v = this.voices[i];
      if (!v.active) { voice = v; break; }
    }
    // 2. Releasing voice that is already practically inaudible
    if (!voice) {
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        if (v.envStage === 4 && v.envLevel < 0.04) { voice = v; break; }
      }
    }
    // 3. Same note & layer re-strike that is no longer held (re-strike acoustic string)
    if (!voice) {
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        if (v.active && v.midiNote === midiNote && v.layerIndex === layerIndex && (!v.held || v.pedalHeld)) {
          voice = v;
          break;
        }
      }
    }
    // 4. Steal oldest/quietest unheld pedal voice (!v.held && v.pedalHeld)
    if (!voice) {
      let bestPedalTarget = null;
      let bestPedalScore = Infinity;
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        if (v.active && !v.held && v.pedalHeld) {
          const t = v.startTime || 0;
          const score = v.envLevel * 400 + t;
          if (score < bestPedalScore) {
            bestPedalTarget = v;
            bestPedalScore = score;
          }
        }
      }
      voice = bestPedalTarget;
    }
    // 5. Steal non-held voice (release stage or not in heldNotes)
    if (!voice) {
      let bestNonHeld = null;
      let bestNonHeldScore = Infinity;
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        if (v.active && !this.heldNotes.has(v.midiNote)) {
          const t = v.startTime || 0;
          const score = (v.envStage === 4 ? 0 : 500) + v.envLevel * 500 + t;
          if (score < bestNonHeldScore) {
            bestNonHeld = v;
            bestNonHeldScore = score;
          }
        }
      }
      voice = bestNonHeld;
    }
    // 6. Fallback: steal oldest voice overall
    if (!voice) {
      let oldest = this.voices[0];
      let oldestTime = Infinity;
      for (let i = 0; i < maxV; i++) {
        const v = this.voices[i];
        const t = v.startTime || 0;
        if (t < oldestTime) {
          oldest = v;
          oldestTime = t;
        }
      }
      voice = oldest;
    }

    const noteArgs = [instId, midiNote, velocity, gain, layerIndex,
      bufEntry.L, bufEntry.R, playbackRate,
      isLoopable, loopStart, loopEnd,
      attackTime, decayTime, sustainLevel, releaseTime,
      filterCutoff, maxLife, delaySec];

    // Click-free zero-latency voice steal: if voice was actively sounding,
    // crossfade out its previous sample tail over ~2ms while the new note starts immediately.
    // ZERO latency (0.00ms touch-to-sound) - never park or delay note onset!
    if (voice.active && (Math.abs(voice.lastOutL) > 0.001 || Math.abs(voice.lastOutR) > 0.001 || voice.envLevel > 0.02)) {
      voice.stealFadeL = voice.lastOutL;
      voice.stealFadeR = voice.lastOutR;
      voice.stealFadeFrames = Math.max(32, Math.min(128, Math.round(0.002 * this.sampleRate)));
      voice.stealFadeStep = 0;
    } else {
      voice.stealFadeL = 0;
      voice.stealFadeR = 0;
      voice.stealFadeFrames = 0;
      voice.stealFadeStep = 0;
    }

    voice.noteOn(...noteArgs);
    voice.startTime = this.currentTime;
  }

  handleNoteOff(data) {
    const { midiNote, layerIndex, delaySec } = data;
    this.heldNotes.delete(midiNote);
    const maxV = this.polyphonyCap || MAX_VOICES;
    const delayFrames = Number.isFinite(delaySec) && delaySec > 0 ? Math.round(delaySec * this.sampleRate) : 0;
    for (let i = 0; i < maxV; i++) {
      const v = this.voices[i];
      // A note-off that lands inside the click-free steal window (the new note
      // is parked on `pendingReuse` until the tail fades) used to be dropped,
      // so the parked note started anyway and rang until the 15s auto-release.
      // Clearing the park lets the voice keep sounding only if its CURRENT
      // note is a different pitch (checked below).
      if (
        v.pendingReuse &&
        v.pendingReuse[1] === midiNote &&
        (layerIndex === undefined || layerIndex === null || v.pendingReuse[4] === layerIndex)
      ) {
        v.pendingReuse = null;
      }
      if (v.active && v.midiNote === midiNote) {
        if (layerIndex === undefined || layerIndex === null || v.layerIndex === layerIndex) {
          if (delayFrames > 0) {
            v.releaseDelayFrames = delayFrames;
          } else {
            v.noteOff(this.pedalDown, this.currentTime);
          }
        }
      }
    }
  }

  handleFastNoteOff(data) {
    const { midiNote, layerIndex, delaySec } = data;
    this.heldNotes.delete(midiNote);
    const maxV = this.polyphonyCap || MAX_VOICES;
    const delayFrames = Number.isFinite(delaySec) && delaySec > 0 ? Math.round(delaySec * this.sampleRate) : 0;
    for (let i = 0; i < maxV; i++) {
      const v = this.voices[i];
      if (
        v.pendingReuse &&
        v.pendingReuse[1] === midiNote &&
        (layerIndex === undefined || layerIndex === null || v.pendingReuse[4] === layerIndex)
      ) {
        v.pendingReuse = null;
      }
      if (v.active && v.midiNote === midiNote) {
        if (layerIndex === undefined || layerIndex === null || v.layerIndex === layerIndex) {
          if (delayFrames > 0) {
            v.releaseDelayFrames = delayFrames;
          } else {
            v.fastRelease(0.045);
          }
        }
      }
    }
  }

  processMidiEvent(status, note, velocity) {
    const cmd = status & 0xf0;
    if (cmd === 0x90 && velocity > 0) {
      // MIDI note on — but PCM notes come via handleNoteOn with full params
      // This path is only for fallback/SFX
    } else if (cmd === 0x80 || (cmd === 0x90 && velocity === 0)) {
      this.handleNoteOff({ midiNote: note });
    } else if (cmd === 0xb0 && note === 123) {
      for (let i = 0; i < MAX_VOICES; i++) this.voices[i].forceStop();
      this.heldNotes.clear();
    }
  }

  readRingBuffer() {
    if (!this.hasSAB) return;
    const writePtr = Atomics.load(this.header, 0);
    let readPtr = Atomics.load(this.header, 1);
    while (readPtr !== writePtr) {
      const offset = readPtr * 4;
      const status = this.payload[offset];
      const note = this.payload[offset + 1];
      const velocity = this.payload[offset + 2];
      this.processMidiEvent(status, note, velocity);
      readPtr = (readPtr + 1) % 256;
      Atomics.store(this.header, 1, readPtr);
    }
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length < 2) return true;

    const outL = output[0];
    const numFrames = outL.length;

    this.readRingBuffer();

    const numBuses = outputs.length;
    for (let b = 0; b < numBuses; b++) {
      const bus = outputs[b];
      if (bus && bus.length >= 2) {
        bus[0].fill(0);
        bus[1].fill(0);
      } else if (bus && bus[0]) {
        bus[0].fill(0);
      }
    }

    const maxV = this.polyphonyCap || MAX_VOICES;

    // Polyphony-aware output trim
    let activeCount = 0;
    for (let v = 0; v < maxV; v++) {
      const vv = this.voices[v];
      // Only voices that are actually audible count toward the polyphony trim.
      // Near-silent sustained tails (envLevel ~0.02) must not drag the 1/sqrt(N)
      // gain down and mute freshly played notes ("sound disappears after a
      // while of pounding/pads/sustain").
      if (vv.active && vv.envLevel > 0.05) activeCount++;
    }

    // Dynamic sustain sweep safety: when dense glissandos or fast sweeping back-and-forth
    // fill up polyphony under sustain pedal, gently fade the oldest sustained notes
    // whose physical keys have already been released, keeping CPU usage light and preventing underruns.
    if (activeCount > maxV * 0.70) {
      for (let v = 0; v < maxV; v++) {
        const vv = this.voices[v];
        if (vv.active && !vv.held && vv.pedalHeld) {
          const age = this.currentTime - vv.startTime;
          if (age > 0.12) {
            vv.fastRelease(0.045);
          }
        }
      }
    }

    // Overload safety: if active voices exceed 80% of polyphonyCap,
    // accelerate decaying release-stage voices smoothly without abrupt DC cliffs
    if (activeCount > maxV * 0.8) {
      for (let v = 0; v < maxV; v++) {
        const vv = this.voices[v];
        if (vv.active && vv.envStage === 4) {
          vv.releaseTime = Math.min(vv.releaseTime, 0.025);
        }
      }
    }

    // Polyphony headroom: 1-4 single notes (or up to 10 combi layer voices, which are
    // already RMS-normalized by MultiLayerEngine) play at full 0.75 reference level
    // with zero chord ducking; dense sustain-pedal glissandos scale smoothly above that.
    const singleRef = activeCount <= 4 ? 1.0 : Math.sqrt(4.0 / activeCount);
    const targetScale = Math.max(0.42, 0.75 * singleRef);
    this.polyScale += (targetScale - this.polyScale) * 0.12;
    const masterScale = this.polyScale;

    const combiRef = activeCount <= 10 ? 1.0 : Math.sqrt(10.0 / activeCount);
    const combiTarget = Math.max(0.42, 0.75 * combiRef);
    this.polyScaleCombi += (combiTarget - this.polyScaleCombi) * 0.12;

    const exprScale = this.expressionAmount * (this.softPedalDown ? 0.72 : 1.0);
    const softCutMult = this.softPedalDown ? 0.82 : 1.0;

    for (let v = 0; v < maxV; v++) {
      const voice = this.voices[v];
      if (!voice.active) continue;

      // Click-free steal completion: immediate fallback if anything was parked
      if (voice.pendingReuse) {
        const args = voice.pendingReuse;
        voice.pendingReuse = null;
        voice.noteOn(...args);
        voice.startTime = this.currentTime;
      }

      // Handle scheduled note start delay (e.g. demo song lookahead playback)
      if (voice.delayFrames >= numFrames) {
        voice.delayFrames -= numFrames;
        continue;
      }
      let startFrame = 0;
      if (voice.delayFrames > 0) {
        startFrame = voice.delayFrames;
        voice.delayFrames = 0;
      }

      // Handle scheduled noteOff / release delay
      if (voice.releaseDelayFrames > 0) {
        if (voice.releaseDelayFrames >= numFrames) {
          voice.releaseDelayFrames -= numFrames;
        } else {
          voice.releaseDelayFrames = 0;
          voice.noteOff(this.pedalDown, this.currentTime);
        }
      }

      const bufLen = voice.sampleBufferL ? voice.sampleBufferL.length : 0;
      if (bufLen === 0) { voice.forceStop(); continue; }

      // Maximum voice lifetime guard: release voice after maxLife (60s loop, or duration)
      if (voice.startTime > 0 && (this.currentTime - voice.startTime > voice.maxLife)) {
        voice.forceStop();
        continue;
      }

      // Exponential analog-modeled envelope coefficients
      const attackSamples = Math.max(1.0, voice.attackTime * this.sampleRate);
      const attackCoeff = 1.0 - Math.exp(-3.2 / attackSamples);
      const decaySamples = Math.max(1.0, voice.decayTime * this.sampleRate);
      const decayCoeff = Math.exp(-4.605 / decaySamples);
      const releaseDecay = Math.exp(-4.605 / Math.max(1.0, voice.releaseTime * this.sampleRate));

      // TVF transient brightness envelope decays smoothly over ~45ms
      const tvfDecay = Math.exp(-numFrames / (0.045 * this.sampleRate));
      const effectiveNormCutoff = Math.min(1.0, (voice.filterCutoff + voice.filterEnv) * softCutMult);
      voice.filterEnv *= tvfDecay;
      if (voice.filterEnv < 0.001) voice.filterEnv = 0;

      const cutoffHz = Math.max(200, Math.min(20000, effectiveNormCutoff * 20000));
      // True 20 kHz studio bypass when cutoff >= 18.5 kHz (zero high-frequency loss on pianos & synths)
      const bypassFilter = cutoffHz >= 18500;
      // 2-Pole 12dB/oct Cytomic SVF coefficients (Q = 0.707 Butterworth musical contour)
      const svfG = bypassFilter ? 0 : Math.tan(PI * Math.min(0.47, cutoffHz * this.invSampleRate));
      const svfK = 1.4142; // 1 / Q where Q = 0.7071
      const svfA1 = bypassFilter ? 0 : 1.0 / (1.0 + svfG * (svfG + svfK));
      const svfA2 = svfG * svfA1;
      const svfA3 = svfG * svfA2;

      // Route combi layers 0..3 to dedicated stereo output buses 1..4 when available;
      // fall back to bus 0 for single-instrument playback or 1-output test harnesses.
      const busIdx =
        typeof voice.layerIndex === "number" &&
        voice.layerIndex >= 0 &&
        voice.layerIndex < 4 &&
        numBuses > voice.layerIndex + 1 &&
        outputs[voice.layerIndex + 1] &&
        outputs[voice.layerIndex + 1].length >= 2
          ? voice.layerIndex + 1
          : 0;
      const busOutL = outputs[busIdx][0];
      const busOutR = outputs[busIdx][1];

      for (let i = startFrame; i < numFrames; i++) {
        switch (voice.envStage) {
          case 1: // Convex RC Attack (snappy transient onset, smooth top-out at 1.0)
            voice.envLevel += (1.045 - voice.envLevel) * attackCoeff;
            if (voice.envLevel >= 1.0) {
              voice.envLevel = 1.0;
              voice.envStage = 2;
            }
            break;
          case 2: // Exponential Acoustic/Analog Decay
            voice.envLevel = voice.sustainLevel + (voice.envLevel - voice.sustainLevel) * decayCoeff;
            if (voice.envLevel <= voice.sustainLevel + 0.0015) {
              voice.envLevel = voice.sustainLevel;
              voice.envStage = 3;
            }
            break;
          case 3: // Sustain
            if (voice.pedalHeld) {
              const isBgLayer = typeof voice.layerIndex === "number" && voice.layerIndex > 0;
              const holdSec = isBgLayer ? Math.min(6.0, this.sustainHoldSec) : this.sustainHoldSec;
              if (voice.sustainStartTime > 0 && (this.currentTime - voice.sustainStartTime >= holdSec)) {
                voice.pedalHeld = false;
                voice.sostenutoHeld = false;
                voice.envStage = 4; // Smooth release
                voice.releaseTime = Math.min(voice.releaseTime, 0.35);
                break;
              }
              // Natural exponential damper-pedal decay
              const decayFactor = isBgLayer ? 4.5 : 6.0;
              const sustainCoeff = Math.exp(-1.0 / Math.max(1.0, this.sustainDecayTau * this.sampleRate * decayFactor));
              voice.envLevel = Math.max(0.015, voice.envLevel * sustainCoeff);
              if (isBgLayer && voice.envLevel <= 0.018) {
                voice.pedalHeld = false;
                voice.sostenutoHeld = false;
                voice.envStage = 4;
                voice.releaseTime = 0.25;
                break;
              }
            } else if (voice.held) {
              // Key held without pedal: auto-release after heldNoteSec from latency popover modal
              if (voice.startTime > 0 && (this.currentTime - voice.startTime >= this.heldNoteSec)) {
                voice.held = false;
                voice.envStage = 4; // Smooth release
                break;
              }
            }
            break;
          case 4: // Release (Natural acoustic exponential decay - no abrupt cliff/cutoff)
            voice.envLevel *= releaseDecay;
            if (voice.envLevel <= 0.0008) {
              voice.forceStop();
              break;
            }
            break;
        }
        if (!voice.active) break;

        const pos = voice.playbackPosition;
        let sampleL = voice.readSample(pos);
        let sampleR = voice.isStereo && voice.sampleBufferR ? voice.readSampleR(pos) : sampleL;

        let nextPos = pos + voice.playbackRate;
        if (voice.isLoopable && voice.loopEnd > voice.loopStart) {
          while (nextPos >= voice.loopEnd) {
            nextPos -= (voice.loopEnd - voice.loopStart);
          }
        } else if (nextPos >= bufLen) {
          if (voice.held || voice.pedalHeld) {
            // Sample finished but note is still held/sustained: smoothly release
            // the envelope over 35ms instead of repeating the last sample or abruptly
            // zeroing the audio data, eliminating any DC step or crackle artifact.
            if (voice.envStage !== 4) {
              voice.fastRelease(0.035);
            }
            nextPos = bufLen; // past buffer -> readSample will return clean 0
          } else {
            voice.forceStop();
            break;
          }
        }
        voice.playbackPosition = nextPos;

        const amp = voice.envLevel * voice.gain * exprScale *
          (typeof voice.layerIndex === "number" ? this.polyScaleCombi : masterScale);
        let outSampL, outSampR;
        if (bypassFilter) {
          // Keep SVF integrator states warm with current sample so engaging filter later is click-free
          voice.ic2eqL = sampleL;
          voice.ic2eqR = sampleR;
          outSampL = sampleL * amp;
          outSampR = sampleR * amp;
        } else {
          const v3L = sampleL - voice.ic2eqL;
          const v1L = svfA1 * voice.ic1eqL + svfA2 * v3L;
          const v2L = voice.ic2eqL + svfA2 * voice.ic1eqL + svfA3 * v3L;
          voice.ic1eqL = 2.0 * v1L - voice.ic1eqL;
          voice.ic2eqL = 2.0 * v2L - voice.ic2eqL;

          const v3R = sampleR - voice.ic2eqR;
          const v1R = svfA1 * voice.ic1eqR + svfA2 * v3R;
          const v2R = voice.ic2eqR + svfA2 * voice.ic1eqR + svfA3 * v3R;
          voice.ic1eqR = 2.0 * v1R - voice.ic1eqR;
          voice.ic2eqR = 2.0 * v2R - voice.ic2eqR;

          if (voice.ic1eqL > -1e-18 && voice.ic1eqL < 1e-18) voice.ic1eqL = 0;
          if (voice.ic2eqL > -1e-18 && voice.ic2eqL < 1e-18) voice.ic2eqL = 0;
          if (voice.ic1eqR > -1e-18 && voice.ic1eqR < 1e-18) voice.ic1eqR = 0;
          if (voice.ic2eqR > -1e-18 && voice.ic2eqR < 1e-18) voice.ic2eqR = 0;

          outSampL = v2L * amp;
          outSampR = v2R * amp;
        }

        // Smooth zero-latency microfade from previous stolen waveform (eliminates click/pop with 0ms delay)
        if (voice.stealFadeStep < voice.stealFadeFrames) {
          const fadeFrac = 1.0 - (voice.stealFadeStep / voice.stealFadeFrames);
          outSampL += voice.stealFadeL * fadeFrac;
          outSampR += voice.stealFadeR * fadeFrac;
          voice.stealFadeStep++;
        }

        voice.lastOutL = outSampL;
        voice.lastOutR = outSampR;

        busOutL[i] += outSampL;
        busOutR[i] += outSampR;
      }
    }

    // Transparent soft-knee peak protection across all active output buses:
    // Normal signals (|x| <= 0.98) pass 100% unaltered with zero distortion.
    // Excursions above 0.98 are gently and smoothly rounded to avoid flat-top edge crackle.
    for (let b = 0; b < numBuses; b++) {
      const bus = outputs[b];
      if (!bus || bus.length < 2) continue;
      const bL = bus[0];
      const bR = bus[1];
      for (let i = 0; i < numFrames; i++) {
        let l = bL[i];
        let r = bR[i];
        if (!Number.isFinite(l)) l = 0;
        if (!Number.isFinite(r)) r = 0;

        if (l > 0.98) {
          l = 0.98 + 0.20 * Math.tanh((l - 0.98) / 0.20);
        } else if (l < -0.98) {
          l = -0.98 + 0.20 * Math.tanh((l + 0.98) / 0.20);
        }

        if (r > 0.98) {
          r = 0.98 + 0.20 * Math.tanh((r - 0.98) / 0.20);
        } else if (r < -0.98) {
          r = -0.98 + 0.20 * Math.tanh((r + 0.98) / 0.20);
        }

        bL[i] = l;
        bR[i] = r;
      }
    }

    this.currentTime += numFrames * this.invSampleRate;
    return true;
  }
}

if (typeof globalThis.registerProcessor === "function" && !globalThis.__wilsonixPcmRegistered) {
  globalThis.__wilsonixPcmRegistered = true;
  registerProcessor("wilsonix-pcm-processor", WilsonixPcmProcessor);
}
if (typeof globalThis !== "undefined") {
  globalThis.WilsonixPcmProcessor = WilsonixPcmProcessor;
}
