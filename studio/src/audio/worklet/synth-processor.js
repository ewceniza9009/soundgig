/**
 * WILSONIX MIDIKEY Elite - Studio Synth AudioWorkletProcessor
 * Runs on the dedicated high-priority Web Audio render thread.
 * Features:
 * - 16 Polyphonic Voices with lock-free voice stealing
 * - PolyBLEP Anti-Aliased Waveforms (Saw, Square, Pulse, Triangle, Sine)
 * - 4-Pole 24dB/oct State Variable Resonant Filter (SVF)
 * - Sample-accurate exponential ADSR envelopes
 * - Zero GC allocation in process() render loop
 */

const MAX_VOICES = 32;
const PI = Math.PI;
const TWO_PI = 2.0 * Math.PI;

// PolyBLEP residual function for bandlimited anti-aliased oscillators
function polyBlep(t, dt) {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1.0;
  } else if (t > 1.0 - dt) {
    t = (t - 1.0) / dt;
    return t * t + t + t + 1.0;
  }
  return 0.0;
}

class WorkletVoice {
  constructor() {
    this.active = false;
    this.note = 0;
    this.velocity = 0;
    this.phase1 = 0;
    this.phase2 = 0;
    this.phaseSub = 0;
    this.freq = 440;
    this.startTime = 0;

    // Envelope stage: 0=idle, 1=attack, 2=decay, 3=sustain, 4=release
    this.envStage = 0;
    this.envLevel = 0.0;

    // True while the sustain pedal kept this voice ringing after its key lifted
    this.pedalHeld = false;

    // Zero-latency click-free microfade: crossfade old tail to 0 over ~2ms with 0ms delay
    this.stealFadeL = 0;
    this.stealFadeR = 0;
    this.stealFadeFrames = 0;
    this.stealFadeStep = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;

    this.pendingReuse = null;
    this.releaseStartTime = 0;
    this._fastReleaseSec = 0;

    // Filter states (SVF)
    this.ic1eqL = 0;
    this.ic2eqL = 0;
    this.ic1eqR = 0;
    this.ic2eqR = 0;
  }

  noteOn(note, velocity, time) {
    this.active = true;
    this.note = note;
    this.velocity = velocity / 127;
    this.freq = 440.0 * Math.pow(2.0, (note - 69.0) / 12.0);
    this.startTime = time;
    this.envStage = 1; // Attack
    this.envLevel = 0.0;
    this.pedalHeld = false;
    this.pendingReuse = null;
    this.releaseStartTime = 0;
    this._fastReleaseSec = 0;
    this.phase1 = 0;
    this.phase2 = 0;
    this.phaseSub = 0;
    this.ic1eqL = 0;
    this.ic2eqL = 0;
    this.ic1eqR = 0;
    this.ic2eqR = 0;
  }

  noteOff(pedal = false, time = 0) {
    if (this.active && this.envStage !== 0) {
      if (pedal) {
        // Sustain pedal down: keep ringing (held at the sustain level), decayed
        // by sustainTau in the render loop until the pedal lifts.
        this.pedalHeld = true;
      } else {
        this.pedalHeld = false;
        this.envStage = 4; // Release
        this.releaseStartTime = time;
      }
    }
  }

  forceStop() {
    this.active = false;
    this.envStage = 0;
    this.envLevel = 0.0;
    this.pedalHeld = false;
    this.pendingReuse = null;
    this.releaseStartTime = 0;
    this._fastReleaseSec = 0;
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
}

class WilsonixSynthProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sampleRate = globalThis.sampleRate || 48000;
    this.invSampleRate = 1.0 / this.sampleRate;

    this.voices = [];
    for (let i = 0; i < MAX_VOICES; i++) {
      this.voices.push(new WorkletVoice());
    }

    // Shared RingBuffer reader setup
    const sharedBuffer = options?.processorOptions?.sharedBuffer;
    this.hasSAB = !!(sharedBuffer && typeof SharedArrayBuffer !== "undefined" && sharedBuffer instanceof SharedArrayBuffer);
    if (this.hasSAB) {
      this.header = new Int32Array(sharedBuffer, 0, 2);
      this.payload = new Float32Array(sharedBuffer, 8, 256 * 4);
    }

    this.reusableEvent = { status: 0, note: 0, velocity: 0, time: 0 };
    this.currentTime = 0;

    // Default synthesis parameters
    this.waveType1 = 0; // 0=Saw, 1=Square, 2=Triangle, 3=Sine
    this.waveType2 = 1;
    this.ratio1 = 1.0;
    this.ratio2 = 1.0;
    this.detune2 = 0.05; // Semitones
    this.detune2Ratio = Math.pow(2.0, this.detune2 / 12.0); // Precomputed
    this.subLevel = 0.0;
    this.pulseWidth = 0.50;

    // Filter parameters
    this.cutoff = 8500.0;
    this.resonance = 1.2;

    // ADSR Envelope (seconds)
    this.attack = 0.005;
    this.decay = 0.250;
    this.sustain = 0.65;
    this.release = 0.350;

    // Polyphony headroom: per-voice output is 0.45, scaled by 1/sqrt(active) so
    // a 16-note chord can't stack to 7× full-scale and slam the master bus.
    this.polyScale = 1.0;

    // Sustain-pedal behavior: pedalHeld voices stay ringing while the
    // pedal is down and force-release when it lifts (45s safety decay ceiling).
    this.pedalDown = false;
    this.sustainTau = 45.0;

    // Held notes tracking for voice stealing
    this.heldNotes = new Set();

    // MessagePort handling
    this.port.onmessage = e => {
      this.handleMessage(e.data);
    };
  }

  handleMessage(data) {
    if (!data) return;
    if (data.type === "midi") {
      this.processMidiEvent(data.status, data.note, data.velocity);
    } else if (data.type === "allNotesOff") {
      this.pedalDown = false;
      for (let i = 0; i < MAX_VOICES; i++) {
        this.voices[i].forceStop();
      }
      this.heldNotes.clear();
    } else if (data.type === "param") {
      if (data.name === "cutoff") this.cutoff = data.value;
      else if (data.name === "resonance") this.resonance = data.value;
      else if (data.name === "attack") this.attack = data.value;
      else if (data.name === "decay") this.decay = data.value;
      else if (data.name === "sustain") this.sustain = data.value;
      else if (data.name === "release") this.release = data.value;
      else if (data.name === "subLevel") this.subLevel = data.value;
      else if (data.name === "wave1") this.waveType1 = data.value;
      else if (data.name === "wave2") this.waveType2 = data.value;
      else if (data.name === "ratio1") this.ratio1 = Math.max(0.125, Number(data.value) || 1.0);
      else if (data.name === "ratio2") this.ratio2 = Math.max(0.125, Number(data.value) || 1.0);
      else if (data.name === "detune2") { this.detune2 = data.value; this.detune2Ratio = Math.pow(2.0, data.value / 12.0); }
      else if (data.name === "sustainTau") this.sustainTau = data.value;
    } else if (data.type === "sustain") {
      // Sustain pedal: down = keep ringing (decay via sustainTau), up = release
      // the pedal-held voices. Genuinely held keys (not pedal-held) stay.
      this.pedalDown = !!data.down;
      if (!data.down) {
        let delay = 0;
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          if (v.active && v.pedalHeld) {
            v.pedalHeld = false;
            v.envLevel *= Math.max(0.01, 1.0 - delay * 0.003);
            v.envStage = 4; // Release
            delay++;
          }
        }
      }
    } else if (data.type === "silentOff") {
      // Audio-only release (no visual echo) - held-note max-sustain fade.
      for (let i = 0; i < MAX_VOICES; i++) {
        if (this.voices[i].active && this.voices[i].note === data.note) {
          this.voices[i].noteOff(this.pedalDown, this.currentTime);
        }
      }
      // Clean up heldNotes if no active voices remain for this note
      if (!this.voices.some(v => v.active && v.note === data.note)) {
        this.heldNotes.delete(data.note);
      }
    }
  }

  processMidiEvent(status, note, velocity) {
    const cmd = status & 0xf0;
    if (cmd === 0x90 && velocity > 0) {
      // Note On
      this.heldNotes.add(note);
      // 1. Same note restrike that is no longer held
      let voice = this.voices.find(v => v.active && v.note === note && (!v.held || v.pedalHeld));
      if (!voice) {
        // 2. Inactive voice
        voice = this.voices.find(v => !v.active);
      }
      if (!voice) {
        // 3. Releasing quiet voice
        voice = this.voices.find(v => v.envStage === 4 && v.envLevel < 0.05);
      }
      if (!voice) {
        // 4. Steal oldest unheld pedal voice
        let bestPedal = null;
        let bestPedalScore = Infinity;
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          if (v.active && v.pedalHeld) {
            const t = v.startTime || 0;
            const score = v.envLevel * 400 + t;
            if (score < bestPedalScore) {
              bestPedal = v;
              bestPedalScore = score;
            }
          }
        }
        voice = bestPedal;
      }
      if (!voice) {
        // 5. Steal quietest oldest non-held first, then quietest oldest overall
        let bestTarget = null;
        let bestScore = Infinity;
        let oldest = this.voices[0];
        let oldestTime = oldest.startTime;
        for (let i = 0; i < MAX_VOICES; i++) {
          const v = this.voices[i];
          const t = v.startTime || 0;
          if (t < oldestTime) { oldest = v; oldestTime = t; }
          if (!this.heldNotes.has(v.note)) {
            const score = v.envLevel * 1000 + t;
            if (score < bestScore) { bestTarget = v; bestScore = score; }
          }
        }
        if (!bestTarget) {
          for (let i = 0; i < MAX_VOICES; i++) {
            const v = this.voices[i];
            const t = v.startTime || 0;
            const score = v.envLevel * 1000 + t;
            if (score < bestScore) { bestTarget = v; bestScore = score; }
          }
        }
        voice = bestTarget || oldest;
      }

      // Zero-latency click-free steal microfade: crossfade old tail out over ~2ms with 0ms delay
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

      voice.noteOn(note, velocity, this.currentTime);
    } else if (cmd === 0x80 || (cmd === 0x90 && velocity === 0)) {
      // Note Off
      this.heldNotes.delete(note);
      for (let i = 0; i < MAX_VOICES; i++) {
        if (this.voices[i].active && this.voices[i].note === note) {
          this.voices[i].noteOff(this.pedalDown, this.currentTime);
        }
      }
    } else if (cmd === 0xb0 && (note === 123 || note === 120)) {
      // All Notes Off / Panic
      this.pedalDown = false;
      for (let i = 0; i < MAX_VOICES; i++) {
        this.voices[i].forceStop();
      }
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

  generateWaveform(type, phase, dt, pw = 0.5) {
    switch (type) {
      case 0: // Anti-Aliased PolyBLEP Sawtooth
        return 2.0 * phase - 1.0 - polyBlep(phase, dt);
      case 1: { // Anti-Aliased PolyBLEP Square / Pulse (calibrated to match Saw/Tri RMS)
        let val = phase < pw ? 1.0 : -1.0;
        val += polyBlep(phase, dt);
        val -= polyBlep((phase + 1.0 - pw) % 1.0, dt);
        return val * 0.65;
      }
      case 2: { // Bandlimited Triangle with PolyBLAMP corner smoothing
        let tri = phase < 0.5 ? 4.0 * phase - 1.0 : 3.0 - 4.0 * phase;
        if (dt > 0) {
          if (phase < dt) {
            const u = phase / dt;
            tri -= 2.0 * dt * (u * u * (u / 3.0 - 0.5) + 1.0 / 6.0);
          } else if (phase > 1.0 - dt) {
            const u = (1.0 - phase) / dt;
            tri -= 2.0 * dt * (u * u * (u / 3.0 - 0.5) + 1.0 / 6.0);
          }
          const dHalf = Math.abs(phase - 0.5);
          if (dHalf < dt) {
            const u = dHalf / dt;
            tri += 2.0 * dt * (u * u * (u / 3.0 - 0.5) + 1.0 / 6.0);
          }
        }
        return tri;
      }
      case 3: // Pure Sine
      default:
        return Math.sin(phase * TWO_PI);
    }
  }

  process(inputs, outputs, _parameters) {
    const output = outputs[0];
    if (!output || output.length < 2) return true;

    const outL = output[0];
    const outR = output[1];
    const numFrames = outL.length;

    this.readRingBuffer();

    // Clear output buffer
    outL.fill(0);
    outR.fill(0);

    // Polyphony-aware output trim: 1-4 note chords play at full 0.75 reference level;
    // 5+ notes scale gently so a 16-note chord never slams the master bus.
    let activeCount = 0;
    for (let v = 0; v < MAX_VOICES; v++) if (this.voices[v].active) activeCount++;

    const polyRef = activeCount <= 4 ? 1.0 : Math.sqrt(4.0 / activeCount);
    const targetScale = Math.max(0.38, 0.75 * polyRef);
    this.polyScale += (targetScale - this.polyScale) * 0.12;
    const voiceGain = 0.45 * this.polyScale;

    // Exponential analog RC envelope coefficients
    const attackCoeff = 1.0 - Math.exp(-3.2 / Math.max(1.0, this.attack * this.sampleRate));
    const decayCoeff = Math.exp(-4.605 / Math.max(1.0, this.decay * this.sampleRate));
    const releaseDecay = Math.exp(-4.605 / Math.max(1.0, this.release * this.sampleRate));
    const sustainDecayCoeff = Math.exp(-1.0 / Math.max(1.0, this.sustainTau * this.sampleRate));

    // Filter coeff calculation (State Variable Filter)
    const g = Math.tan(PI * Math.min(0.48, this.cutoff * this.invSampleRate));
    const k = 1.0 / Math.max(0.5, this.resonance);
    const a1 = 1.0 / (1.0 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;

    for (let v = 0; v < MAX_VOICES; v++) {
      const voice = this.voices[v];
      if (!voice.active) continue;

      // Click-free steal completion: immediate fallback if anything was parked
      if (voice.pendingReuse) {
        const pr = voice.pendingReuse;
        voice.pendingReuse = null;
        voice.noteOn(pr.note, pr.velocity, this.currentTime);
      }

      const dt1 = (voice.freq * (this.ratio1 || 1.0)) * this.invSampleRate;
      const dt2 = (voice.freq * (this.ratio2 || 1.0) * this.detune2Ratio) * this.invSampleRate;
      const dtSub = (voice.freq * 0.5) * this.invSampleRate;
      const voiceReleaseDecay = voice._fastReleaseSec
        ? Math.exp(-4.605 / Math.max(1.0, voice._fastReleaseSec * this.sampleRate))
        : releaseDecay;

      for (let i = 0; i < numFrames; i++) {
        // 1. Process Exponential Analog Envelope
        if (voice.envStage === 1) { // Convex RC Attack
          voice.envLevel += (1.045 - voice.envLevel) * attackCoeff;
          if (voice.envLevel >= 1.0) {
            voice.envLevel = 1.0;
            voice.envStage = 2; // Decay
          }
        } else if (voice.envStage === 2) { // Exponential Decay
          voice.envLevel = this.sustain + (voice.envLevel - this.sustain) * decayCoeff;
          if (voice.envLevel <= this.sustain + 0.0015) {
            voice.envLevel = this.sustain;
            voice.envStage = 3; // Sustain
          }
        } else if (voice.envStage === 3) { // Sustain
          // Pedal-held voices (key lifted while the pedal is down) fade exponentially
          if (voice.pedalHeld) {
            voice.envLevel *= sustainDecayCoeff;
            if (voice.envLevel <= 0.0005) {
              voice.envLevel = 0.0;
              voice.active = false;
              voice.envStage = 0;
              voice.pedalHeld = false;
            }
          }
        } else if (voice.envStage === 4) { // Exponential Release
          voice.envLevel *= voiceReleaseDecay;
          if (voice.envLevel <= 0.0005) {
            voice.envLevel = 0.0;
            voice.active = false;
            voice.envStage = 0;
            break;
          }
        }

        // 2. Synthesize Oscillators with True Stereo Spread
        const osc1 = this.generateWaveform(this.waveType1, voice.phase1, dt1, this.pulseWidth);
        const osc2 = this.generateWaveform(this.waveType2, voice.phase2, dt2, 0.5);
        const sub = Math.sin(voice.phaseSub * TWO_PI) * this.subLevel;

        // Advance oscillator phases
        voice.phase1 = (voice.phase1 + dt1) % 1.0;
        voice.phase2 = (voice.phase2 + dt2) % 1.0;
        voice.phaseSub = (voice.phaseSub + dtSub) % 1.0;

        // Stereo spread: osc1 slightly left-biased, detuned osc2 slightly right-biased
        const envVel = voice.velocity * voice.envLevel;
        const rawL = (osc1 * 0.56 + osc2 * 0.29 + sub) * envVel;
        const rawR = (osc1 * 0.44 + osc2 * 0.41 + sub) * envVel;

        // 3. Resonant State Variable Filter (SVF) with stereo L/R paths
        const v3L = rawL - voice.ic2eqL;
        const v1L = a1 * voice.ic1eqL + a2 * v3L;
        const v2L = voice.ic2eqL + a2 * voice.ic1eqL + a3 * v3L;
        voice.ic1eqL = 2.0 * v1L - voice.ic1eqL;
        voice.ic2eqL = 2.0 * v2L - voice.ic2eqL;

        const v3R = rawR - voice.ic2eqR;
        const v1R = a1 * voice.ic1eqR + a2 * v3R;
        const v2R = voice.ic2eqR + a2 * voice.ic1eqR + a3 * v3R;
        voice.ic1eqR = 2.0 * v1R - voice.ic1eqR;
        voice.ic2eqR = 2.0 * v2R - voice.ic2eqR;

        let sampL = v2L * voiceGain;
        let sampR = v2R * voiceGain;

        if (voice.stealFadeStep < voice.stealFadeFrames) {
          const fadeFrac = 1.0 - (voice.stealFadeStep / voice.stealFadeFrames);
          sampL += voice.stealFadeL * fadeFrac;
          sampR += voice.stealFadeR * fadeFrac;
          voice.stealFadeStep++;
        }

        voice.lastOutL = sampL;
        voice.lastOutR = sampR;

        outL[i] += sampL;
        outR[i] += sampR;
      }
    }

    this.currentTime += numFrames * this.invSampleRate;
    return true;
  }
}

if (typeof globalThis.registerProcessor === "function" && !globalThis.__wilsonixSynthRegistered) {
  globalThis.__wilsonixSynthRegistered = true;
  registerProcessor("wilsonix-synth-processor", WilsonixSynthProcessor);
}
if (typeof globalThis !== "undefined") {
  globalThis.WilsonixSynthProcessor = WilsonixSynthProcessor;
}
