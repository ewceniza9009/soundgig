/**
 * Standalone per-layer/split/looper insert FX processor and lazy grid helpers.
 * Extracted verbatim from native-pcm-engine.js and re-exported there.
 */

// P2.3: Lazy materialization for the LayerInsertProcessor grids. A Proxy that
// only instantiates a bus the first time a caller actually reads that slot, so
// an engine that never uses layer FX / looper buses allocates zero insert nodes
// (22 processors x ~5 gain nodes idle was always in the graph before).
// NOTE: retrieving the raw backing store via LAZY_INSERT_RAW or calling
// forEach() NEVER materializes new buses - iteration only sees what exists.
export const LAZY_INSERT_RAW = Symbol("lazyInsertRaw");
export function createLazyInsertGrid(build, size) {
  const rows = [];
  const proxy = new Proxy(rows, {
    get(target, prop) {
      if (prop === LAZY_INSERT_RAW) return target;
      const idx = Number(prop);
      if (Number.isInteger(idx) && idx >= 0) {
        if (size !== undefined && idx >= size) return undefined;
        return target[idx] ?? (target[idx] = build(idx));
      }
      if (prop === "forEach") {
        return (cb) => {
          for (let i = 0; i < rows.length; i++) {
            if (rows[i] !== undefined) cb(rows[i], i);
          }
        };
      }
      return Reflect.get(target, prop);
    },
    has(target, prop) {
      return Reflect.has(target, prop);
    },
  });
  return proxy;
}
export function createLazySplitZone(build) {
  const raw = {};
  const proxy = new Proxy(raw, {
    get(target, prop) {
      return target[prop] ?? (target[prop] = build(prop));
    },
    ownKeys() {
      return Reflect.ownKeys(raw);
    },
    getOwnPropertyDescriptor() {
      return { configurable: true, enumerable: true };
    },
  });
  return proxy;
}

export class LayerInsertProcessor {
  constructor(ctx, destinationNode) {
    this.ctx = ctx;
    this.destination = destinationNode;
    this.input = ctx.createGain();
    this.baseInputGain = 1.0;
    this.currentFx = "clean";

    this.input.channelCount = 2;
    this.input.channelCountMode = "explicit";
    this.input.channelInterpretation = "speakers";

    this.dryGain = ctx.createGain();
    this.wetGain = ctx.createGain();
    this.dryGain.gain.value = 1.0;
    this.wetGain.gain.value = 0.0;

    this.effectChainInput = ctx.createGain();
    this.effectChainOutput = ctx.createGain();

    this.dryGain.channelCount = 2;
    this.dryGain.channelCountMode = "explicit";
    this.dryGain.channelInterpretation = "speakers";

    this.wetGain.channelCount = 2;
    this.wetGain.channelCountMode = "explicit";
    this.wetGain.channelInterpretation = "speakers";

    this.effectChainOutput.channelCount = 2;
    this.effectChainOutput.channelCountMode = "explicit";
    this.effectChainOutput.channelInterpretation = "speakers";

    // Post-Insert FX Sum Bus -> 4-Band Parametric EQ -> Studio Compressor -> Stereo Pan -> Destination + Aux Sends
    this.postInsertBus = ctx.createGain();
    this.input.connect(this.dryGain);
    this.dryGain.connect(this.postInsertBus);

    this.input.connect(this.effectChainInput);
    this.effectChainOutput.connect(this.wetGain);
    this.wetGain.connect(this.postInsertBus);

    // 4-Band Parametric EQ (unity pass-through when all band gains == 0 dB)
    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = "lowshelf";
    this.eqLow.frequency.value = 120;
    this.eqLow.gain.value = 0;

    this.eqLowMid = ctx.createBiquadFilter();
    this.eqLowMid.type = "peaking";
    this.eqLowMid.frequency.value = 450;
    this.eqLowMid.Q.value = 1.0;
    this.eqLowMid.gain.value = 0;

    this.eqHighMid = ctx.createBiquadFilter();
    this.eqHighMid.type = "peaking";
    this.eqHighMid.frequency.value = 3200;
    this.eqHighMid.Q.value = 1.0;
    this.eqHighMid.gain.value = 0;

    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = "highshelf";
    this.eqHigh.frequency.value = 8500;
    this.eqHigh.gain.value = 0;

    this.postInsertBus.connect(this.eqLow);
    this.eqLow.connect(this.eqLowMid);
    this.eqLowMid.connect(this.eqHighMid);
    this.eqHighMid.connect(this.eqHigh);

    // Per-Channel Parallel/Serial Studio Compressor
    this.compDryGain = ctx.createGain();
    this.compDryGain.gain.value = 1.0;
    this.compWetGain = ctx.createGain();
    this.compWetGain.gain.value = 0.0;
    this.compNode = ctx.createDynamicsCompressor();
    this.compNode.threshold.value = -24;
    this.compNode.knee.value = 8;
    this.compNode.ratio.value = 4;
    this.compNode.attack.value = 0.015;
    this.compNode.release.value = 0.12;
    this.postCompBus = ctx.createGain();

    this.eqHigh.connect(this.compDryGain);
    this.compDryGain.connect(this.postCompBus);
    this.eqHigh.connect(this.compNode);
    this.compNode.connect(this.compWetGain);
    this.compWetGain.connect(this.postCompBus);

    // Per-Channel Stereo Panner
    this.panNode = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    this.panValue = 0;
    this.postCompBus.connect(this.panNode);
    this.panNode.connect(this.destination);

    // Per-Channel Post-Pan Aux Sends (REV A = Hall, REV B = Shimmer)
    this.sendAGain = ctx.createGain();
    this.sendAGain.gain.value = 0.0;
    this.sendBGain = ctx.createGain();
    this.sendBGain.gain.value = 0.0;
    this.panNode.connect(this.sendAGain);
    this.panNode.connect(this.sendBGain);
    this._auxConnected = false;
    this.reverbSendA = 0;
    this.reverbSendB = 0;
    this.eqState = null;
    this.compState = null;

    this.activeFxNodes = [];
    this._flushRestore = null;
    this.engine = null;
    this.sustainActive = false;
    this.sustainedVoices = new Set();
    this.setEffect("clean");
  }

  setEq(eqState) {
    this.eqState = eqState ? { ...eqState } : null;
    const now = this.ctx.currentTime || 0;
    const on = !!(eqState && eqState.enabled !== false);
    const lowFreq = Math.max(20, Math.min(800, Number(eqState?.lowFreq) || 120));
    const lowMidFreq = Math.max(100, Math.min(2500, Number(eqState?.lowMidFreq) || 450));
    const lowMidQ = Math.max(0.2, Math.min(10, Number(eqState?.lowMidQ) || 1.0));
    const highMidFreq = Math.max(800, Math.min(10000, Number(eqState?.highMidFreq) || 3200));
    const highMidQ = Math.max(0.2, Math.min(10, Number(eqState?.highMidQ) || 1.0));
    const highFreq = Math.max(2000, Math.min(18000, Number(eqState?.highFreq) || 8500));

    const clampDb = (v) => (on ? Math.max(-18, Math.min(18, Number(v) || 0)) : 0);
    this.eqLow.frequency.setTargetAtTime(lowFreq, now, 0.015);
    this.eqLow.gain.setTargetAtTime(clampDb(eqState?.lowGain), now, 0.015);
    this.eqLowMid.frequency.setTargetAtTime(lowMidFreq, now, 0.015);
    this.eqLowMid.Q.setTargetAtTime(lowMidQ, now, 0.015);
    this.eqLowMid.gain.setTargetAtTime(clampDb(eqState?.lowMidGain), now, 0.015);
    this.eqHighMid.frequency.setTargetAtTime(highMidFreq, now, 0.015);
    this.eqHighMid.Q.setTargetAtTime(highMidQ, now, 0.015);
    this.eqHighMid.gain.setTargetAtTime(clampDb(eqState?.highMidGain), now, 0.015);
    this.eqHigh.frequency.setTargetAtTime(highFreq, now, 0.015);
    this.eqHigh.gain.setTargetAtTime(clampDb(eqState?.highGain), now, 0.015);
  }

  setComp(compState) {
    this.compState = compState ? { ...compState } : null;
    const now = this.ctx.currentTime || 0;
    const on = !!(compState && compState.enabled !== false);
    if (!on) {
      this.compDryGain.gain.setTargetAtTime(1.0, now, 0.015);
      this.compWetGain.gain.setTargetAtTime(0.0, now, 0.015);
      return;
    }
    const rawMix = compState.amount !== undefined
      ? Number(compState.amount) / 100
      : (compState.mix !== undefined ? Number(compState.mix) : 0.5);
    const mix = Math.max(0, Math.min(1, Number.isFinite(rawMix) ? rawMix : 0.5));
    const thresh = Math.max(-60, Math.min(0, Number.isFinite(Number(compState.threshold)) ? Number(compState.threshold) : -24));
    const ratio = Math.max(1, Math.min(20, Number(compState.ratio) || 4));
    const attackSec = Math.max(0.001, Math.min(0.5, (Number(compState.attack) || 15) / 1000));
    const releaseSec = Math.max(0.01, Math.min(1.0, (Number(compState.release) || 120) / 1000));
    const rawMakeup = compState.gain !== undefined ? Number(compState.gain) : Number(compState.makeupDb);
    const makeupDb = Math.max(-12, Math.min(18, Number.isFinite(rawMakeup) ? rawMakeup : 2.0));
    const makeupLin = Math.pow(10, makeupDb / 20);

    this.compNode.threshold.setTargetAtTime(thresh, now, 0.015);
    this.compNode.ratio.setTargetAtTime(ratio, now, 0.015);
    this.compNode.attack.setTargetAtTime(attackSec, now, 0.015);
    this.compNode.release.setTargetAtTime(releaseSec, now, 0.015);
    this.compDryGain.gain.setTargetAtTime(1.0 - mix, now, 0.015);
    this.compWetGain.gain.setTargetAtTime(mix * makeupLin, now, 0.015);
  }

  getCompReductionDb() {
    if (!this.compState || this.compState.enabled === false) return 0;
    const red = Number(this.compNode?.reduction) || 0;
    return Math.abs(red);
  }

  setPan(pan) {
    const p = Math.max(-1, Math.min(1, Number(pan) || 0));
    this.panValue = p;
    if (this.panNode && this.panNode.pan) {
      const now = this.ctx.currentTime || 0;
      this.panNode.pan.setTargetAtTime(p, now, 0.015);
    }
  }

  setAuxSends(sendA, sendB) {
    const a = Number.isFinite(Number(sendA)) ? Math.max(0, Math.min(1, Number(sendA))) : this.reverbSendA;
    const b = Number.isFinite(Number(sendB)) ? Math.max(0, Math.min(1, Number(sendB))) : this.reverbSendB;
    this.reverbSendA = a;
    this.reverbSendB = b;
    if ((a > 0 || b > 0) && !this._auxConnected && this.engine && typeof this.engine._ensureAuxBuses === "function") {
      const buses = this.engine._ensureAuxBuses();
      if (buses) {
        try {
          this.sendAGain.connect(buses.hallInput);
          this.sendBGain.connect(buses.shimmerInput);
          this._auxConnected = true;
        } catch (e) {}
      }
    }
    const now = this.ctx.currentTime || 0;
    this.sendAGain.gain.setTargetAtTime(a * 0.65, now, 0.02);
    this.sendBGain.gain.setTargetAtTime(b * 0.55, now, 0.02);
  }

  setSustain(isDown) {
    this.sustainActive = !!isDown;
    if (!this.sustainActive) {
      const now = this.ctx.currentTime;
      this.sustainedVoices.forEach((v) => {
        try {
          if (v.src) v.src.loop = false;
          // Ramp to silence: the old setValueAtTime(0.0) + disconnect-while-
          // still-audible was a hard step discontinuity (audible pop on every
          // sustain release / looper stop).
          v.voiceGain.gain.cancelScheduledValues(now);
          v.voiceGain.gain.setValueAtTime(v.voiceGain.gain.value || 0.0, now);
          v.voiceGain.gain.setTargetAtTime(0.0, now, 0.012);
          if (v.src) {
            try { v.src.stop(now + 0.08); } catch (e) {}
          }
          if (this.engine) {
            // Disconnect + return the nodes to the pool only once silent.
            if (v.src) {
              v.src.onended = () => {
                try { v.src.onended = null; } catch (e) {}
                this.engine.removeVoice(v.midiNote, v);
              };
            } else {
              this.engine.removeVoice(v.midiNote, v);
            }
          } else if (v.src) {
            // No engine back-reference (standalone insert): still disconnect,
            // but after the fade - the old code cut the source mid-signal.
            setTimeout(() => {
              try { v.src.disconnect(); } catch (e) {}
            }, 150);
          }
        } catch (e) {}
      });
      this.sustainedVoices.clear();
    }
  }

  flush() {
    try {
      const now = this.ctx.currentTime;
      this.sustainedVoices?.forEach((v) => {
        try {
          v.voiceGain.gain.cancelScheduledValues(now);
          v.voiceGain.gain.setValueAtTime(v.voiceGain.gain.value || 0.0, now);
          v.voiceGain.gain.setTargetAtTime(0, now, 0.03);
          v.src.stop(now + 0.1);
        } catch (e) {}
      });
      this.sustainedVoices?.clear();

      // Capture the pre-choke state ONCE per mute window. Preserve current input level
      // if non-zero, or fall back to baseInputGain (1.0 by default) so an earlier interrupted
      // flush or transient zero can never permanently strand input.gain at 0.0.
      const currentInputGain = this.input?.gain ? this.input.gain.value : 1.0;
      const targetInputGain =
        currentInputGain > 0.001
          ? currentInputGain
          : (typeof this.baseInputGain === "number" && this.baseInputGain > 0.001 ? this.baseInputGain : 1.0);
      const restore = this._flushRestore || {
        input: targetInputGain,
        dry: this.dryGain?.gain ? this.dryGain.gain.value : null,
        wet: this.wetGain?.gain ? this.wetGain.gain.value : null,
        fx: this.activeFxNodes.map((node) => (node.gain ? node.gain.value : null)),
        timer: 0,
      };
      this._flushRestore = restore;

      // Temporarily mute insert input & dryGain to choke ANY orphaned or zombie nodes
      if (this.input?.gain) {
        this.input.gain.cancelScheduledValues(now);
        this.input.gain.setValueAtTime(0.0, now);
      }
      if (this.dryGain?.gain) {
        this.dryGain.gain.cancelScheduledValues(now);
        this.dryGain.gain.setValueAtTime(0.0, now);
      }

      this.wetGain.gain.cancelScheduledValues(now);
      this.wetGain.gain.setValueAtTime(0.0, now);
      this.activeFxNodes.forEach((node) => {
        try {
          if (node.gain && node.gain.cancelScheduledValues) {
            node.gain.cancelScheduledValues(now);
            node.gain.setValueAtTime(0.0, now);
          }
        } catch (e) {}
      });

      if (!restore.timer) {
        restore.timer = setTimeout(() => {
          restore.timer = 0;
          // setEffect() superseded this window - its gains are authoritative.
          if (this._flushRestore !== restore) return;
          this._flushRestore = null;
          const t = this.ctx.currentTime;
          try {
            if (restore.input !== null && this.input?.gain) {
              this.input.gain.cancelScheduledValues(t);
              this.input.gain.setTargetAtTime(restore.input, t, 0.02);
            }
            if (restore.dry !== null && this.dryGain?.gain) {
              this.dryGain.gain.cancelScheduledValues(t);
              this.dryGain.gain.setTargetAtTime(restore.dry, t, 0.02);
            }
            if (restore.wet !== null && this.wetGain?.gain) {
              this.wetGain.gain.cancelScheduledValues(t);
              this.wetGain.gain.setTargetAtTime(restore.wet, t, 0.02);
            }
            this.activeFxNodes.forEach((node, i) => {
              if (node.gain && restore.fx[i] != null) {
                node.gain.setTargetAtTime(restore.fx[i], t, 0.02);
              }
            });
          } catch (e) {}
        }, 40);
      }
    } catch (e) {}
  }

  setEffect(fxType) {
    // A pending flush() restore would otherwise fire 40ms later and overwrite
    // the gains this call is about to set authoritatively. Because flush()
    // muted this.input.gain to 0.0, we MUST restore this.input.gain here too!
    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (this._flushRestore) {
      if (this._flushRestore.timer) clearTimeout(this._flushRestore.timer);
      this._flushRestore = null;
    }
    const targetInputGain =
      typeof this.baseInputGain === "number" ? this.baseInputGain : 1.0;
    if (this.input?.gain) {
      this.input.gain.cancelScheduledValues(now);
      this.input.gain.setValueAtTime(targetInputGain, now);
    }

    this.currentFx = fxType || "clean";
    this.dryGain.gain.cancelScheduledValues(now);
    this.wetGain.gain.cancelScheduledValues(now);

    try {
      this.effectChainInput.disconnect();
      this.activeFxNodes.forEach((node) => {
        try {
          if (node.stop) node.stop();
          node.disconnect();
        } catch (e) {}
      });
      this.activeFxNodes = [];
    } catch (e) {}

    if (this.currentFx === "clean") {
      this.dryGain.gain.setValueAtTime(1.0, now);
      this.wetGain.gain.setValueAtTime(0.0, now);
      return;
    }

    const isSerialInsert = [
      "air_eq",
      "warm_eq",
      "punch_comp",
      "tube_warm",
      "tube_lead",
      "distortion_metal",
      "lofi_vinyl",
      "tape_lowpass",
      "trance_delay",
      "shred_stack",
      "trance_gate",
      "sidechain_pump",
      "tremolo_pulse",
      "opto_tremolo_16th",
      "autopan_wide",
      "autopan_fast",
      "rotary_fast",
      "rotary_slow",
      "tape_sat_master",
    ].includes(this.currentFx);

    const WET_BLEND = {
      chorus_lush: 0.34,
      chorus_vintage: 0.3,
      analog_juno_chorus: 0.3,
      reverb_hall: 0.34,
      reverb_plate: 0.28,
      reverb_room: 0.24,
      delay_tape: 0.24,
      delay_dub: 0.24,
      phaser_6stage: 0.35,
      phaser_deep: 0.4,
      flanger_stereo: 0.32,
      supersaw_unison: 0.42,
      spring_surf: 0.3,
      slapback_vocal: 0.28,
      gated_cannon: 0.32,
    };

    if (isSerialInsert) {
      this.dryGain.gain.setValueAtTime(0.0, now);
      this.wetGain.gain.setValueAtTime(1.0, now);
    } else {
      this.dryGain.gain.setValueAtTime(1.0, now);
      this.wetGain.gain.setValueAtTime(
        WET_BLEND[this.currentFx] ?? 0.15,
        now,
      );
    }

    switch (this.currentFx) {
      case "chorus_lush":
      case "chorus_vintage": {
        const isLush = this.currentFx === "chorus_lush";
        const delayL = ctx.createDelay(0.1);
        const delayR = ctx.createDelay(0.1);
        delayL.delayTime.value = isLush ? 0.022 : 0.019;
        delayR.delayTime.value = isLush ? 0.026 : 0.023;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = isLush ? 0.65 : 0.5;
        const lfoGainL = ctx.createGain();
        const lfoGainR = ctx.createGain();
        const depth = isLush ? 0.0028 : 0.0022;
        lfoGainL.gain.value = depth;
        lfoGainR.gain.value = depth * 0.78;
        lfo.connect(lfoGainL);
        lfo.connect(lfoGainR);
        lfoGainL.connect(delayL.delayTime);
        lfoGainR.connect(delayR.delayTime);
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 120;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 8500;
        this.effectChainInput.connect(hp);
        hp.connect(lp);
        lp.connect(delayL);
        lp.connect(delayR);
        const merger = ctx.createChannelMerger(2);
        delayL.connect(merger, 0, 0);
        delayR.connect(merger, 0, 1);
        merger.connect(this.effectChainOutput);
        lfo.start();
        this.activeFxNodes.push(
          delayL,
          delayR,
          lfo,
          lfoGainL,
          lfoGainR,
          hp,
          lp,
          merger,
        );
        break;
      }
      case "autopan_wide":
      case "autopan_fast": {
        const panner = ctx.createStereoPanner
          ? ctx.createStereoPanner()
          : ctx.createGain();
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = this.currentFx === "autopan_fast" ? 2.5 : 1.2;
        if (ctx.createStereoPanner) {
          const lfoGain = ctx.createGain();
          lfoGain.gain.value = 0.25;
          lfo.connect(lfoGain);
          lfoGain.connect(panner.pan);
          lfo.start();
          this.activeFxNodes.push(panner, lfo, lfoGain);
        }
        this.effectChainInput.connect(panner);
        panner.connect(this.effectChainOutput);
        break;
      }
      case "rotary_fast":
      case "rotary_slow": {
        const filter = ctx.createBiquadFilter();
        filter.type = "peaking";
        filter.frequency.value = 850;
        filter.Q.value = 1.0;
        filter.gain.value = 1.4;
        const panner = ctx.createStereoPanner
          ? ctx.createStereoPanner()
          : ctx.createGain();
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = this.currentFx === "rotary_fast" ? 4.2 : 0.9;
        if (ctx.createStereoPanner) {
          const lfoGain = ctx.createGain();
          lfoGain.gain.value = 0.15;
          lfo.connect(lfoGain);
          lfoGain.connect(panner.pan);
          lfo.start();
          this.activeFxNodes.push(lfo, lfoGain);
        }
        this.effectChainInput.connect(filter);
        filter.connect(panner);
        panner.connect(this.effectChainOutput);
        this.activeFxNodes.push(filter, panner);
        break;
      }
      case "tube_warm":
      case "tube_lead": {
        const shaper = ctx.createWaveShaper();
        const drive = this.currentFx === "tube_lead" ? 0.7 : 0.35;
        const n_samples = 4096;
        const curve = new Float32Array(n_samples);
        const k = 1.0 + drive * 3.5;
        for (let i = 0; i < n_samples; ++i) {
          const x = (i * 2) / n_samples - 1;
          curve[i] = Math.tanh(x * k) * 0.85;
        }
        shaper.curve = curve;
        shaper.oversample = "4x";
        const cab = ctx.createBiquadFilter();
        cab.type = "lowpass";
        cab.frequency.value = this.currentFx === "tube_lead" ? 4200 : 6500;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 80;
        this.effectChainInput.connect(hp);
        hp.connect(shaper);
        shaper.connect(cab);
        cab.connect(this.effectChainOutput);
        this.activeFxNodes.push(hp, shaper, cab);
        break;
      }
      case "distortion_metal": {
        const dist = ctx.createWaveShaper();
        const n_samples = 4096;
        const curve = new Float32Array(n_samples);
        for (let i = 0; i < n_samples; ++i) {
          const x = (i * 2) / n_samples - 1;
          curve[i] = Math.tanh(x * 3.6) * 0.8;
        }
        dist.curve = curve;
        dist.oversample = "4x";
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 90;
        const cab = ctx.createBiquadFilter();
        cab.type = "lowpass";
        cab.frequency.value = 3800;
        this.effectChainInput.connect(hp);
        hp.connect(dist);
        dist.connect(cab);
        cab.connect(this.effectChainOutput);
        this.activeFxNodes.push(hp, dist, cab);
        break;
      }
      case "shred_stack": {
        const dc = ctx.createBiquadFilter();
        dc.type = "highpass";
        dc.frequency.value = 80;
        const scream = ctx.createBiquadFilter();
        scream.type = "peaking";
        scream.frequency.value = 2800;
        scream.Q.value = 1.0;
        scream.gain.value = 6.0;
        const shred = ctx.createWaveShaper();
        const n_samples = 4096;
        const curve = new Float32Array(n_samples);
        for (let i = 0; i < n_samples; ++i) {
          const x = (i * 2) / n_samples - 1;
          curve[i] = Math.tanh(x * 4.2) * 0.78;
        }
        shred.curve = curve;
        shred.oversample = "4x";
        const tight = ctx.createBiquadFilter();
        tight.type = "highpass";
        tight.frequency.value = 110;
        const cab = ctx.createBiquadFilter();
        cab.type = "lowpass";
        cab.frequency.value = 3600;
        this.effectChainInput.connect(dc);
        dc.connect(scream);
        scream.connect(shred);
        shred.connect(tight);
        tight.connect(cab);
        cab.connect(this.effectChainOutput);
        this.activeFxNodes.push(dc, scream, shred, tight, cab);
        break;
      }
      case "phaser_6stage":
      case "phaser_deep": {
        const ap1 = ctx.createBiquadFilter();
        ap1.type = "allpass";
        ap1.frequency.value = 900;
        ap1.Q.value = 0.7;
        const ap2 = ctx.createBiquadFilter();
        ap2.type = "allpass";
        ap2.frequency.value = 1800;
        ap2.Q.value = 0.7;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = this.currentFx === "phaser_deep" ? 0.35 : 0.8;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 300;
        lfo.connect(lfoGain);
        lfoGain.connect(ap1.frequency);
        lfoGain.connect(ap2.frequency);
        lfo.start();
        this.effectChainInput.connect(ap1);
        ap1.connect(ap2);
        ap2.connect(this.effectChainOutput);
        this.activeFxNodes.push(ap1, ap2, lfo, lfoGain);
        break;
      }
      case "flanger_stereo": {
        const delay = ctx.createDelay(0.05);
        delay.delayTime.value = 0.0035;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = 0.45;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.0018;
        lfo.connect(lfoGain);
        lfoGain.connect(delay.delayTime);
        lfo.start();
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 140;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 4500;
        const fbDcBlock = ctx.createBiquadFilter();
        fbDcBlock.type = "highpass";
        fbDcBlock.frequency.value = 80;
        const feedback = ctx.createGain();
        feedback.gain.value = 0.22;
        this.effectChainInput.connect(hp);
        hp.connect(delay);
        delay.connect(lp);
        lp.connect(fbDcBlock);
        fbDcBlock.connect(feedback);
        feedback.connect(delay);
        lp.connect(this.effectChainOutput);
        this.activeFxNodes.push(
          delay,
          lfo,
          lfoGain,
          hp,
          lp,
          fbDcBlock,
          feedback,
        );
        break;
      }
      case "delay_tape":
      case "delay_dub": {
        const delayL = ctx.createDelay(2.0);
        const delayR = ctx.createDelay(2.0);
        const dt = this.currentFx === "delay_dub" ? 0.42 : 0.28;
        delayL.delayTime.value = dt;
        delayR.delayTime.value = dt * 1.333;
        const fbDcL = ctx.createBiquadFilter();
        fbDcL.type = "highpass";
        fbDcL.frequency.value = 80;
        const fbDcR = ctx.createBiquadFilter();
        fbDcR.type = "highpass";
        fbDcR.frequency.value = 80;
        const feedbackL = ctx.createGain();
        const feedbackR = ctx.createGain();
        const fb = this.currentFx === "delay_dub" ? 0.38 : 0.3;
        feedbackL.gain.value = fb;
        feedbackR.gain.value = fb;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 140;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 3200;
        this.effectChainInput.connect(hp);
        hp.connect(lp);
        lp.connect(delayL);
        lp.connect(delayR);
        delayL.connect(fbDcL);
        fbDcL.connect(feedbackL);
        feedbackL.connect(delayL);
        delayR.connect(fbDcR);
        fbDcR.connect(feedbackR);
        feedbackR.connect(delayR);
        const merger = ctx.createChannelMerger(2);
        delayL.connect(merger, 0, 0);
        delayR.connect(merger, 0, 1);
        merger.connect(this.effectChainOutput);
        this.activeFxNodes.push(
          delayL,
          delayR,
          hp,
          lp,
          fbDcL,
          fbDcR,
          feedbackL,
          feedbackR,
          merger,
        );
        break;
      }
      case "reverb_hall":
      case "reverb_plate":
      case "reverb_room": {
        const isHall = this.currentFx === "reverb_hall";
        const isPlate = this.currentFx === "reverb_plate";
        const dampHz = isPlate ? 7000 : isHall ? 5000 : 4200;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 150;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = dampHz;
        this.effectChainInput.connect(hp);
        hp.connect(lp);
        const tapsL = isHall
          ? [0.023, 0.045, 0.078, 0.112]
          : [0.016, 0.032, 0.054, 0.082];
        const tapsR = isHall
          ? [0.029, 0.052, 0.086, 0.125]
          : [0.021, 0.039, 0.063, 0.095];
        const weights = [0.45, 0.35, 0.25, 0.15];
        const sumL = ctx.createGain();
        const sumR = ctx.createGain();
        sumL.gain.value = 0.5;
        sumR.gain.value = 0.5;
        const nodes = [hp, lp, sumL, sumR];
        for (let i = 0; i < tapsL.length; i++) {
          const dL = ctx.createDelay(0.3);
          dL.delayTime.value = tapsL[i];
          const gL = ctx.createGain();
          gL.gain.value = weights[i];
          lp.connect(dL);
          dL.connect(gL);
          gL.connect(sumL);
          const dR = ctx.createDelay(0.3);
          dR.delayTime.value = tapsR[i];
          const gR = ctx.createGain();
          gR.gain.value = weights[i];
          lp.connect(dR);
          dR.connect(gR);
          gR.connect(sumR);
          nodes.push(dL, dR, gL, gR);
        }
        const apL = ctx.createBiquadFilter();
        apL.type = "allpass";
        apL.frequency.value = 1800;
        apL.Q.value = 0.7;
        sumL.connect(apL);
        const apR = ctx.createBiquadFilter();
        apR.type = "allpass";
        apR.frequency.value = 2200;
        apR.Q.value = 0.7;
        sumR.connect(apR);
        const merger = ctx.createChannelMerger(2);
        apL.connect(merger, 0, 0);
        apR.connect(merger, 0, 1);
        merger.connect(this.effectChainOutput);
        nodes.push(apL, apR, merger);
        this.activeFxNodes.push(...nodes);
        break;
      }
      case "air_eq": {
        const eq = ctx.createBiquadFilter();
        eq.type = "highshelf";
        eq.frequency.value = 4500;
        eq.gain.value = 3.5;
        this.effectChainInput.connect(eq);
        eq.connect(this.effectChainOutput);
        this.activeFxNodes.push(eq);
        break;
      }
      case "warm_eq": {
        const low = ctx.createBiquadFilter();
        low.type = "lowshelf";
        low.frequency.value = 180;
        low.gain.value = 1.0;
        const high = ctx.createBiquadFilter();
        high.type = "lowpass";
        high.frequency.value = 7500;
        this.effectChainInput.connect(low);
        low.connect(high);
        high.connect(this.effectChainOutput);
        this.activeFxNodes.push(low, high);
        break;
      }
      case "punch_comp": {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -16.0;
        comp.knee.value = 8.0;
        comp.ratio.value = 2.8;
        comp.attack.value = 0.012;
        comp.release.value = 0.14;
        this.effectChainInput.connect(comp);
        comp.connect(this.effectChainOutput);
        this.activeFxNodes.push(comp);
        break;
      }
      case "lofi_vinyl": {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 220;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 3800;
        this.effectChainInput.connect(hp);
        hp.connect(lp);
        lp.connect(this.effectChainOutput);
        this.activeFxNodes.push(hp, lp);
        break;
      }
      case "tape_lowpass": {
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 6500;
        lp.Q.value = 0.7;
        this.effectChainInput.connect(lp);
        lp.connect(this.effectChainOutput);
        this.activeFxNodes.push(lp);
        break;
      }
      case "trance_gate": {
        // The old base=1.0 + square LFO ±1.0 produced a gain sweep of 0↔2 — the
        // "open" half of the gate amplified by 2×, clipping into the limiter.
        // Use 0.5 ± 0.5 so the swing is a clean 0→1.
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0.5;
        const lfo = ctx.createOscillator();
        lfo.type = "square";
        lfo.frequency.value = 4.0;
        const gateGain = ctx.createGain();
        gateGain.gain.value = 0.5;
        lfo.connect(gateGain);
        gateGain.connect(gainNode.gain);
        lfo.start();
        this.effectChainInput.connect(gainNode);
        gainNode.connect(this.effectChainOutput);
        this.activeFxNodes.push(gainNode, lfo, gateGain);
        break;
      }
      case "sidechain_pump": {
        // Base 1.0 + sine ±0.4 swept gain 0.6→1.4, so the open half slammed 40%
        // past unity into the limiter. Use 0.75 ± 0.25 for a clean 0.5→1.0 swing.
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0.75;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = 2.0;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.25;
        lfo.connect(lfoGain);
        lfoGain.connect(gainNode.gain);
        lfo.start();
        this.effectChainInput.connect(gainNode);
        gainNode.connect(this.effectChainOutput);
        this.activeFxNodes.push(gainNode, lfo, lfoGain);
        break;
      }
      case "trance_delay": {
        const delayL = ctx.createDelay(1.0);
        delayL.delayTime.value = 0.375;
        const delayR = ctx.createDelay(1.0);
        delayR.delayTime.value = 0.5625;
        const fbL = ctx.createGain();
        fbL.gain.value = 0.55;
        const fbR = ctx.createGain();
        fbR.gain.value = 0.55;
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 5500;
        const dcL = ctx.createBiquadFilter();
        dcL.type = "highpass";
        dcL.frequency.value = 60;
        const dcR = ctx.createBiquadFilter();
        dcR.type = "highpass";
        dcR.frequency.value = 60;
        const merger = ctx.createChannelMerger(2);
        this.effectChainInput.connect(filter);
        filter.connect(delayL);
        filter.connect(delayR);
        delayL.connect(fbL);
        fbL.connect(dcL);
        dcL.connect(delayL);
        delayR.connect(fbR);
        fbR.connect(dcR);
        dcR.connect(delayR);
        delayL.connect(merger, 0, 0);
        delayR.connect(merger, 0, 1);
        merger.connect(this.effectChainOutput);
        this.activeFxNodes.push(
          delayL,
          delayR,
          fbL,
          fbR,
          filter,
          dcL,
          dcR,
          merger,
        );
        break;
      }
      case "supersaw_unison": {
        const delays = [];
        const detunes = [-0.08, -0.04, 0.0, 0.04, 0.08];
        for (const d of detunes) {
          const del = ctx.createDelay(0.1);
          del.delayTime.value = 0.012 + Math.abs(d) * 0.005;
          const pitchLfo = ctx.createOscillator();
          pitchLfo.type = "sine";
          pitchLfo.frequency.value = 0.3 + Math.abs(d) * 2;
          const pitchGain = ctx.createGain();
          pitchGain.gain.value = 0.0003;
          pitchLfo.connect(pitchGain);
          pitchGain.connect(del.delayTime);
          const g = ctx.createGain();
          g.gain.value = 0.2;
          this.effectChainInput.connect(del);
          del.connect(g);
          g.connect(this.effectChainOutput);
          pitchLfo.start();
          delays.push(del, pitchLfo, pitchGain, g);
        }
        this.activeFxNodes.push(...delays);
        break;
      }
      case "tremolo_pulse": {
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0.65;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = 3.8;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.35;
        lfo.connect(lfoGain);
        lfoGain.connect(gainNode.gain);
        lfo.start();
        this.effectChainInput.connect(gainNode);
        gainNode.connect(this.effectChainOutput);
        this.activeFxNodes.push(gainNode, lfo, lfoGain);
        break;
      }
      case "spring_surf": {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 220;
        const drip = ctx.createBiquadFilter();
        drip.type = "peaking";
        drip.frequency.value = 3400;
        drip.Q.value = 2.5;
        drip.gain.value = 5.0;
        const d1 = ctx.createDelay(0.2);
        d1.delayTime.value = 0.038;
        const fb1 = ctx.createGain();
        fb1.gain.value = 0.45;
        this.effectChainInput.connect(hp);
        hp.connect(drip);
        drip.connect(d1);
        d1.connect(fb1);
        fb1.connect(d1);
        d1.connect(this.effectChainOutput);
        this.activeFxNodes.push(hp, drip, d1, fb1);
        break;
      }
      case "slapback_vocal": {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 160;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 3400;
        const slap = ctx.createDelay(0.3);
        slap.delayTime.value = 0.095;
        this.effectChainInput.connect(hp);
        hp.connect(lp);
        lp.connect(slap);
        slap.connect(this.effectChainOutput);
        this.activeFxNodes.push(hp, lp, slap);
        break;
      }
      case "gated_cannon": {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 180;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 7500;
        const d1 = ctx.createDelay(0.3);
        d1.delayTime.value = 0.045;
        const d2 = ctx.createDelay(0.3);
        d2.delayTime.value = 0.085;
        const d3 = ctx.createDelay(0.3);
        d3.delayTime.value = 0.14;
        this.effectChainInput.connect(hp);
        hp.connect(lp);
        lp.connect(d1);
        lp.connect(d2);
        lp.connect(d3);
        d1.connect(this.effectChainOutput);
        d2.connect(this.effectChainOutput);
        d3.connect(this.effectChainOutput);
        this.activeFxNodes.push(hp, lp, d1, d2, d3);
        break;
      }
      case "tape_sat_master": {
        const bump = ctx.createBiquadFilter();
        bump.type = "peaking";
        bump.frequency.value = 65;
        bump.gain.value = 1.5;
        bump.Q.value = 0.9;
        const shaper = ctx.createWaveShaper();
        shaper.oversample = "4x";
        const n = 2048;
        const curve = new Float32Array(n);
        const k = 2.2;
        for (let i = 0; i < n; i++) {
          const x = (i * 2) / n - 1;
          curve[i] = Math.tanh(k * x) / Math.tanh(k);
        }
        shaper.curve = curve;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 14500;
        this.effectChainInput.connect(bump);
        bump.connect(shaper);
        shaper.connect(lp);
        lp.connect(this.effectChainOutput);
        this.activeFxNodes.push(bump, shaper, lp);
        break;
      }
      case "analog_juno_chorus": {
        const delayL = ctx.createDelay(0.1);
        const delayR = ctx.createDelay(0.1);
        delayL.delayTime.value = 0.022;
        delayR.delayTime.value = 0.027;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = 0.75;
        const lfoGainL = ctx.createGain();
        const lfoGainR = ctx.createGain();
        lfoGainL.gain.value = 0.0006;
        lfoGainR.gain.value = 0.0005;
        lfo.connect(lfoGainL);
        lfo.connect(lfoGainR);
        lfoGainL.connect(delayL.delayTime);
        lfoGainR.connect(delayR.delayTime);
        this.effectChainInput.connect(delayL);
        this.effectChainInput.connect(delayR);
        const merger = ctx.createChannelMerger(2);
        delayL.connect(merger, 0, 0);
        delayR.connect(merger, 0, 1);
        merger.connect(this.effectChainOutput);
        lfo.start();
        this.activeFxNodes.push(
          delayL,
          delayR,
          lfo,
          lfoGainL,
          lfoGainR,
          merger,
        );
        break;
      }
      case "opto_tremolo_16th": {
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0.75;
        const lfo = ctx.createOscillator();
        lfo.type = "sine";
        lfo.frequency.value = 5.5;
        const lfoGain = ctx.createGain();
        lfoGain.gain.value = 0.25;
        lfo.connect(lfoGain);
        lfoGain.connect(gainNode.gain);
        lfo.start();
        this.effectChainInput.connect(gainNode);
        gainNode.connect(this.effectChainOutput);
        this.activeFxNodes.push(gainNode, lfo, lfoGain);
        break;
      }
      default:
        this.effectChainInput.connect(this.effectChainOutput);
        break;
    }
  }
}
