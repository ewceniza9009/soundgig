/**
 * Ableton & Workstation Master FX Rack Manager
 * Chains: Tube Drive -> Phaser -> Korg Chorus -> Rotary -> Ping-Pong Delay -> Algorithmic Reverb -> EQ & Limiter
 */

import { GrandPianoAcoustics } from "./effects/piano-acoustics.js";
import { TubeDrive } from "./effects/tube-drive.js";
import { AutoPan } from "./effects/auto-pan.js";
import { StereoPhaser } from "./effects/phaser.js";
import { StereoFlanger } from "./effects/flanger.js";
import { KorgStereoChorus } from "./effects/chorus.js";
import { RotarySpeaker } from "./effects/rotary.js";
import { TremoloPulse } from "./effects/tremolo.js";
import { PingPongDelay } from "./effects/delay.js";
import { AlgorithmicReverb } from "./effects/reverb.js";
import { StudioEqLimiter } from "./effects/eq-limiter.js";
import { SpringReverb } from "./effects/spring-reverb.js";
import { SlapbackTapeDelay } from "./effects/slapback-delay.js";
import { GatedReverb } from "./effects/gated-reverb.js";
import { MasterTapeSaturation } from "./effects/tape-saturation.js";
import { ShimmerReverb } from "./effects/shimmer-reverb.js";
import { DubSpaceEcho } from "./effects/dub-echo.js";
import { DynamicAutoWah } from "./effects/auto-wah.js";
import { TalkboxFormantFilter } from "./effects/talkbox-filter.js";
import { VinylLoFiTape } from "./effects/vinyl-lofi.js";
import { StudioCompressor } from "./effects/compressor.js";
import { BitcrusherDecimator } from "./effects/bitcrusher.js";
import { HaasStereoWidener } from "./effects/stereo-widener.js";
import { rustBridge } from "./rust-native-bridge.js";

export class FxRackManager {
  constructor(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();

    // Instantiate all elite effects
    this.pianoAcoustics = new GrandPianoAcoustics(ctx);
    this.compressor = new StudioCompressor(ctx);
    this.autoWah = new DynamicAutoWah(ctx);
    this.talkbox = new TalkboxFormantFilter(ctx);
    this.tube = new TubeDrive(ctx);
    this.bitcrusher = new BitcrusherDecimator(ctx);
    this.vinylLoFi = new VinylLoFiTape(ctx);
    this.stereoWidener = new HaasStereoWidener(ctx);
    this.autopan = new AutoPan(ctx);
    this.phaser = new StereoPhaser(ctx);
    this.flanger = new StereoFlanger(ctx);
    this.chorus = new KorgStereoChorus(ctx);
    this.rotary = new RotarySpeaker(ctx);
    this.tremolo = new TremoloPulse(ctx);
    this.slapback = new SlapbackTapeDelay(ctx);
    this.dubEcho = new DubSpaceEcho(ctx);
    this.delay = new PingPongDelay(ctx);
    this.springReverb = new SpringReverb(ctx);
    this.shimmerReverb = new ShimmerReverb(ctx);
    this.gatedReverb = new GatedReverb(ctx);
    this.reverb = new AlgorithmicReverb(ctx);
    this.tapeSat = new MasterTapeSaturation(ctx);

    this.presetTrimNode = ctx.createGain();
    this.presetTrimNode.gain.value = 1.0;

    // Studio Mastering Glue Leveler:
    // High -6.0 dBFS threshold and gentle 1.35:1 ratio preserve 100% of natural
    // pianissimo-to-fortissimo dynamic expression while gently gluing fortissimo peaks.
    this.loudnessLeveler = ctx.createDynamicsCompressor();
    this.loudnessLeveler.threshold.value = -6.0;
    this.loudnessLeveler.knee.value = 8.0;
    this.loudnessLeveler.ratio.value = 1.35;
    this.loudnessLeveler.attack.value = 0.045;
    this.loudnessLeveler.release.value = 0.180;

    this.masterEq = new StudioEqLimiter(ctx);
    this.onPresetChangeCallback = null;

    // Preset switches are control-plane operations. A generation token keeps a
    // slow async applyPreset() from completing after a newer preset/program
    // selection has already taken over the shared rack.
    this._presetRequestId = 0;
    this._unmuteTimer = null;

    if (typeof window !== "undefined") {
      window.__pianoAcoustics = this.pianoAcoustics;
    }

    this.chainEffects();
  }

  // DYNAMIC SERIES CHAIN. Instead of permanently wiring all 14 effect slots
  // (their 14 dry-gain junctions stayed in the graph whenever ANY effect was
  // engaged — wasted render threads on modest laptops → overrun static), the
  // audio graph is rebuilt from ONLY the engaged effects, in rack order.
  //
  //   all bypassed:  input ─► fastPathGain ─► presetTrim ─► masterEq ─► output
  //   some engaged:  input ─► fx1.input ─► fx1.output ─► fx2.input ─► ... ─► presetTrim ─► masterEq ─► output
  //
  // Whole-graph rebuilds happen only on FX toggle / preset load (UI actions),
  // never on the audio-note hot path, so cost is irrelevant. Bypassed effects
  // are physically absent from the graph → zero render-thread pull.
  _updateChainRouting() {
    if (this._bootstrapping) return;
    const engaged = this._chainEffects.filter(e => e.enabled);

    // Tear down the previous topology completely (disconnect all outputs).
    try { this.input.disconnect(); } catch (e) {}
    try { this.fastPathGain.disconnect(); } catch (e) {}
    if (this._chainEngaged) {
      this._chainEngaged.forEach(e => {
        try { e.output.disconnect(); } catch (err) {}
      });
    }

    if (engaged.length === 0) {
      // FAST PATH: single unity gain — the absolute minimum graph.
      this.input.connect(this.fastPathGain);
      this.fastPathGain.connect(this.presetTrimNode);
    } else {
      // SERIES PATH: only engaged effects, in rack order.
      this.input.connect(engaged[0].input);
      for (let i = 0; i < engaged.length - 1; i++) {
        engaged[i].output.connect(engaged[i + 1].input);
      }
      engaged[engaged.length - 1].output.connect(this.presetTrimNode);
    }

    this._chainEngaged = engaged;
    this.chainConnected = engaged.length > 0;
    if (rustBridge.enabled) {
      rustBridge.queueFxSync(this);
    }
  }

  chainEffects() {
    // FAST PATH: direct unity route used when every effect is bypassed.
    // input -> fastPathGain -> presetTrim -> masterEq -> output
    this.fastPathGain = this.ctx.createGain();
    this.fastPathGain.gain.value = 1.0;
    this.input.connect(this.fastPathGain);
    this.fastPathGain.connect(this.presetTrimNode);
    this.presetTrimNode.connect(this.loudnessLeveler);
    this.loudnessLeveler.connect(this.masterEq.input);
    this.masterEq.output.connect(this.output);

    const chain = [
      this.pianoAcoustics,
      this.compressor,
      this.autoWah,
      this.talkbox,
      this.tube,
      this.bitcrusher,
      this.vinylLoFi,
      this.stereoWidener,
      this.autopan,
      this.phaser,
      this.flanger,
      this.chorus,
      this.rotary,
      this.tremolo,
      this.slapback,
      this.dubEcho,
      this.delay,
      this.springReverb,
      this.shimmerReverb,
      this.gatedReverb,
      this.reverb,
      this.tapeSat,
    ];
    this._chainEffects = chain;
    this._chainEngaged = null;
    this.chainConnected = false;

    // Route every setBypass caller (rack presets, FX UI, engine patches) through
    // a single point that rebuilds the dynamic series chain.
    this._bypassBatch = false;
    this._bypassBatchQueue = [];

    chain.forEach(effect => {
      const orig = effect.setBypass ? effect.setBypass.bind(effect) : null;
      effect.setBypass = bypassed => {
        if (orig) orig(bypassed);
        if (this._bypassBatch) {
          this._bypassBatchQueue.push(effect);
        } else {
          this._updateChainRouting();
        }
      };
    });

    // Also wrap Master EQ setters & bypass + every FX unit parameter setter so
    // preset loads (Triton IFX/MFX, Combi presets, Device Rack UI) always push live FX to Rust!
    if (rustBridge.enabled) {
      const wrapSetters = (unit) => {
        if (!unit) return;
        const proto = Object.getPrototypeOf(unit);
        for (const name of Object.getOwnPropertyNames(proto)) {
          if (name === "setBypass" || !name.startsWith("set")) continue;
          if (typeof unit[name] !== "function") continue;
          const origFn = unit[name].bind(unit);
          unit[name] = (...args) => {
            const res = origFn(...args);
            if (!this._bootstrapping) rustBridge.queueFxSync(this);
            return res;
          };
        }
      };
      chain.forEach(wrapSetters);
      wrapSetters(this.masterEq);
      if (this.masterEq?.setBypass) {
        const origEqBypass = this.masterEq.setBypass.bind(this.masterEq);
        this.masterEq.setBypass = (bypassed) => {
          origEqBypass(bypassed);
          if (!this._bootstrapping) rustBridge.queueFxSync(this);
        };
      }
    }

    this._flushBypassBatch = () => {
      if (this._bypassBatchQueue.length > 0) {
        this._bypassBatchQueue = [];
        this._updateChainRouting();
      }
    };

    // Defer wiring until all defaults are applied, so the fast path engages once.
    this._bootstrapping = true;

    // Default: 100% Clean Studio Concert Grand (Pure pristine samples)
    this.pianoAcoustics.setBypass(true);
    this.compressor.setBypass(true);
    this.autoWah.setBypass(true);
    this.talkbox.setBypass(true);
    this.tube.setBypass(true);
    this.bitcrusher.setBypass(true);
    this.vinylLoFi.setBypass(true);
    this.stereoWidener.setBypass(true);
    this.autopan.setBypass(true);
    this.phaser.setBypass(true);
    this.flanger.setBypass(true);
    this.rotary.setBypass(true);
    this.tremolo.setBypass(true);
    this.slapback.setBypass(true);
    this.dubEcho.setBypass(true);
    this.delay.setBypass(true);
    this.chorus.setBypass(true);
    this.springReverb.setBypass(true);
    this.shimmerReverb.setBypass(true);
    this.gatedReverb.setBypass(true);
    this.tapeSat.setBypass(true);
    // Default: 100% clean, ALL effects (incl. reverb) bypassed → the FX fast-path
    // short-circuit stays active for instant touch-to-sound. Enable any effect in
    // the UI when you want ambience/tone shaping (that engages the series chain).
    this.reverb.setBypass(true);
    this.reverb.setMix(0.12);
    this.reverb.setDecay(1.6);

    // Apply the default topology once (fast path).
    this._bootstrapping = false;
    this._updateChainRouting();
  }

  triggerDubThrow(durationSec = 2.5) {
    if (this.dubEcho) this.dubEcho.triggerDubThrow(durationSec);
  }

  setPresetTrim(val, instant = false) {
    if (!this.presetTrimNode) return;
    const g = Math.max(0.2, Math.min(1.5, val));
    if (instant) {
      this.presetTrimNode.gain.cancelScheduledValues(this.ctx.currentTime);
      this.presetTrimNode.gain.setValueAtTime(g, this.ctx.currentTime);
    } else {
      this.presetTrimNode.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02);
    }
  }

  // Smooth quick dip during preset switch to prevent clicks while clearing FX tails
  muteOutput(holdSec = 0.025) {
    if (this._unmuteTimer) {
      clearTimeout(this._unmuteTimer);
      this._unmuteTimer = null;
    }
    const now = this.ctx.currentTime;
    try {
      if (this.output?.gain) {
        this.output.gain.cancelScheduledValues(now);
        this.output.gain.setValueAtTime(this.output.gain.value, now);
        this.output.gain.linearRampToValueAtTime(0, now + 0.005);
        this.output.gain.setValueAtTime(0, now + holdSec);
      }
      if (this.input?.gain) {
        this.input.gain.cancelScheduledValues(now);
        this.input.gain.setValueAtTime(this.input.gain.value, now);
        this.input.gain.linearRampToValueAtTime(0, now + 0.005);
        this.input.gain.setValueAtTime(0, now + holdSec);
      }
    } catch (e) {}
    // Defer chain rebuild to next tick
    if (!this._deferredRebuild) {
      this._deferredRebuild = true;
      setTimeout(() => {
        this._deferredRebuild = false;
        if (!this._bootstrapping) this._updateChainRouting();
      }, 0);
    }
  }

  unmuteOutput() {
    const now = this.ctx.currentTime;
    try {
      if (this.output?.gain) {
        this.output.gain.cancelScheduledValues(now);
        this.output.gain.setValueAtTime(0, now);
        this.output.gain.linearRampToValueAtTime(1.0, now + 0.015);
      }
      if (this.input?.gain) {
        this.input.gain.cancelScheduledValues(now);
        this.input.gain.setValueAtTime(0, now);
        this.input.gain.linearRampToValueAtTime(1.0, now + 0.015);
      }
    } catch (e) {}
    if (!this._deferredRebuild) {
      this._deferredRebuild = true;
      setTimeout(() => {
        this._deferredRebuild = false;
        if (!this._bootstrapping) this._updateChainRouting();
      }, 0);
    }
  }

  // Reset all effect parameters to safe defaults — prevents old preset bleed
  resetAllEffects() {
    this.presetTrimNode?.gain?.setValueAtTime(1.0, this.ctx.currentTime);

    // Reset EQ to flat
    this.masterEq?.setLowGain(0);
    this.masterEq?.setHighGain(0);
    this.masterEq?.setMidGain(0);

    // Reset compressor
    this.compressor?.setThreshold(-20);
    this.compressor?.setKnee?.(12);
    this.compressor?.setRatio(4);
    this.compressor?.setAttack(0.003);
    this.compressor?.setRelease(0.14);
    this.compressor?.setMakeup?.(0);
    this.compressor?.setMix?.(0);

    // Reset drive / saturation
    this.tube?.setDrive(0);
    this.tube?.setTone?.(12000);
    this.tube?.setMix?.(0);
    this.tapeSat?.setDrive(0);
    this.tapeSat?.setWarmth?.(0.6);
    this.tapeSat?.setMix?.(0);
    this.bitcrusher?.setBits(16);
    this.bitcrusher?.setDownsample?.(20000);
    this.bitcrusher?.setDrive?.(1.0);
    this.bitcrusher?.setMix?.(0);

    // Reset modulation — zero all wet/dry and rate
    this.chorus?.setMix(0);
    this.chorus?.setRate?.(1.4);
    this.chorus?.setDepth?.(0.5);
    this.phaser?.setMix(0);
    this.phaser?.setRate?.(0.6);
    this.flanger?.setMix(0);
    this.flanger?.setRate?.(0.5);
    this.flanger?.setDepth?.(0.5);
    this.flanger?.setFeedback?.(0);
    this.rotary?.setSpeed("brake");
    this.rotary?.setMix?.(0);
    this.tremolo?.setDepth(0);
    this.tremolo?.setRate?.(4.5);
    this.tremolo?.setMix?.(0);
    this.autopan?.setMix(0);
    this.autopan?.setRate?.(2.0);
    this.autopan?.setDepth?.(0);
    this.autoWah?.setMix(0);
    this.autoWah?.setResonance?.(2.0);
    this.autoWah?.setSensitivity?.(0.5);

    // Reset delays — flush feedback buffers instantly
    this.delay?.flush();
    this.delay?.setFeedback?.(0);
    this.delay?.setDivision?.(0.375);
    this.delay?.setMix(0);
    this.slapback?.setDelayTime?.(0.095);
    this.slapback?.setTone?.(3400);
    this.slapback?.setMix(0);  // slapback has no feedback param (zero-feedback by design)
    this.dubEcho?.flush();
    this.dubEcho?.setFeedback(0);
    this.dubEcho?.setMix(0);

    // Reset reverbs — zero wet gains to kill tails instantly
    this.reverb?.setDecay?.(1.6);
    this.reverb?.setPreDelay?.(18);
    this.reverb?.setDamping?.(4400);
    this.reverb?.setMix(0);
    this.springReverb?.setTone?.(3200);
    this.springReverb?.setDecay?.(2.2);
    this.springReverb?.setMix(0);
    this.shimmerReverb?.setDecay?.(3.0);
    this.shimmerReverb?.setShimmer(0);
    this.shimmerReverb?.setMix(0);
    this.gatedReverb?.setGateTime?.(180);
    this.gatedReverb?.setMix(0);

    // Reset special FX
    this.talkbox?.setMix(0);
    this.vinylLoFi?.setWobble?.(0);
    this.vinylLoFi?.setMix(0);
    this.stereoWidener?.setWidth?.(1.0);
    this.stereoWidener?.setHaasDelay?.(12);
    this.stereoWidener?.setMix(0);

    // Reset piano acoustics
    this.pianoAcoustics?.setSympatheticResonance(0);
    this.pianoAcoustics?.setSoundboardBloom(0);
    this.pianoAcoustics?.setHammerHardness?.(0.5);
    this.pianoAcoustics?.setPedalNoise?.(0);
    this.pianoAcoustics?.setLidPosition?.("open");
  }

  // Start a synchronous program-specific FX rebuild. This invalidates any
  // in-flight preset switch and clears every tail before the caller applies
  // its own deterministic effect staging.
  beginProgramFxUpdate() {
    this._presetRequestId += 1;
    this.muteOutput();
    this._bootstrapping = true;
    this._bypassBatch = true;
    this._bypassBatchQueue = [];
    this.resetAllEffects();
    this._chainEffects.forEach((effect) => effect.setBypass(true));
    this.masterEq?.setBypass(false);
  }

  endProgramFxUpdate() {
    this._currentPreset = null;
    this._bootstrapping = false;
    this._bypassBatch = false;
    this._flushBypassBatch();
    if (rustBridge.enabled) rustBridge.queueFxSync(this);
    if (!this._deferPresetChangeCallback && this.onPresetChangeCallback) {
      try { this.onPresetChangeCallback(); } catch (e) {}
    }
    this._unmuteTimer = setTimeout(() => {
      this._unmuteTimer = null;
      this.unmuteOutput();
    }, 25);
  }

  // Batched, non-destructive state update used by per-patch FX memory restore.
  // It still owns the generation and the short mute/unmute pair. If it overlaps
  // an in-flight applyPreset(), the stale preset is invalidated here and this
  // transaction is responsible for restoring gain at the end.
  beginFxStateUpdate() {
    this._presetRequestId += 1;
    this.muteOutput();
    this._bootstrapping = true;
    this._bypassBatch = true;
    this._bypassBatchQueue = [];
  }

  endFxStateUpdate() {
    this._bootstrapping = false;
    this._bypassBatch = false;
    this._flushBypassBatch();
    if (rustBridge.enabled) rustBridge.queueFxSync(this);
    this._unmuteTimer = setTimeout(() => {
      this._unmuteTimer = null;
      this.unmuteOutput();
    }, 25);
  }

  /**
   * Synchronous factory FX preset staging for patch/combi/rig switches.
   * Eliminates the setTimeout(0) window where patch sync or FX memory recall
   * could observe a transient all-bypassed rack.
   */
  applyPresetSync(presetName) {
    this.beginProgramFxUpdate();
    try {
      this._applyPresetSettings(presetName);
    } finally {
      this._currentPreset = presetName;
      this._bootstrapping = false;
      this._bypassBatch = false;
      this._flushBypassBatch();
      if (rustBridge.enabled) rustBridge.queueFxSync(this);
      this._unmuteTimer = setTimeout(() => {
        this._unmuteTimer = null;
        this.unmuteOutput();
      }, 25);
    }
    if (!this._deferPresetChangeCallback && this.onPresetChangeCallback) {
      try { this.onPresetChangeCallback(); } catch (e) {}
    }
  }

  async applyPreset(presetName) {
    const requestId = ++this._presetRequestId;
    // Smooth quick dip to clear old FX tails before building new preset
    this.muteOutput();

    this._bootstrapping = true;
    this._bypassBatch = true;
    this._bypassBatchQueue = [];
    try {
      // Reset all effect parameters to safe defaults before enabling new ones
      this.resetAllEffects();

      // Bypass EVERY chain effect unit (batched) so no prior preset unit can bleed
      this._chainEffects.forEach((effect) => effect.setBypass(true));
      this.masterEq?.setBypass(false);

      // Yield to main thread to prevent blocking
      await new Promise(r => setTimeout(r, 0));
      if (requestId !== this._presetRequestId) return;

      this._applyPresetSettings(presetName);
    } finally {
      // A newer program/preset selection owns the rack now. Leave its flags and
      // unmute schedule alone so a stale switch cannot undo it.
      if (requestId === this._presetRequestId) {
        this._currentPreset = presetName;
        this._bootstrapping = false;
        this._bypassBatch = false;
        this._flushBypassBatch();
        // Hold dip for 25ms so old FX tails clear cleanly before returning gain
        this._unmuteTimer = setTimeout(() => {
          this._unmuteTimer = null;
          this.unmuteOutput();
        }, 25);
      }
    }

    if (requestId !== this._presetRequestId) return;
    if (this.onPresetChangeCallback) {
      try { this.onPresetChangeCallback(); } catch (e) {}
    }
  }

  _applyPresetSettings(presetName) {
      switch (presetName) {
        case "dub_space_echo":
        case "reggae_dub":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.dubEcho.setBypass(false);
          this.dubEcho.setFeedback(0.32);
          this.dubEcho.setMix(0.24);
          this.springReverb.setBypass(false);
          this.springReverb.setMix(0.18);
          this.reverb.setBypass(true);
          this.masterEq.setLowGain(0.5);
          this.masterEq.setHighGain(0.5);
          break;

        case "shimmer_ethereal":
        case "worship_shimmer":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.chorus.setBypass(false);
          this.chorus.setMix(0.20);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.shimmerReverb.setBypass(false);
          this.shimmerReverb.setShimmer(0.40);
          this.shimmerReverb.setDecay(2.0);
          this.shimmerReverb.setMix(0.25);
          this.reverb.setBypass(true);
          break;

        case "funk_auto_wah":
        case "reggae_wah":
          this.setPresetTrim(1.0);
          this.autoWah.setBypass(false);
          this.autoWah.setSensitivity(1.0);
          this.autoWah.setResonance(2.2);
          this.tube.setBypass(true);
          this.chorus.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.10);
          break;

        case "talkbox_vocal":
          this.setPresetTrim(1.0);
          this.talkbox.setBypass(false);
          this.talkbox.setMix(1.0); // 100% genuine talkbox mouth tube sound
          this.tube.setBypass(false);
          this.tube.setDrive(0.35); // Heil driver tube saturation
          this.chorus.setBypass(false);
          this.chorus.setMix(0.18);
          this.slapback.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.18);
          this.delay.setBypass(false);
          this.delay.setMix(0.22);
          this.delay.setTime(0.280);
          this.delay.setFeedback(0.25);
          break;

        case "lofi_vinyl_tape":
          this.setPresetTrim(1.0);
          this.vinylLoFi.setBypass(false);
          this.vinylLoFi.setWobble(0.45);
          this.vinylLoFi.setMix(0.60);
          this.tapeSat.setBypass(false);
          this.tapeSat.setDrive(0.20);
          this.springReverb.setBypass(false);
          this.springReverb.setMix(0.12);
          break;
        case "synthesizer_you_surf":
        case "surf_guitar":
        case "surf_synth":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.chorus.setBypass(true);
          this.rotary.setBypass(true);
          this.slapback.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(true);
          this.gatedReverb.setBypass(true);
          this.springReverb.setBypass(false);
          this.springReverb.setTone(3400);
          this.springReverb.setDecay(2.4);
          this.springReverb.setMix(0.40);
          this.tapeSat.setBypass(false);
          this.tapeSat.setDrive(0.30);
          this.tapeSat.setWarmth(0.65);
          this.masterEq.setLowGain(1.0);
          this.masterEq.setHighGain(2.0);
          break;

        case "synthesizer_you_pad":
        case "juno_synth_pad":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.slapback.setBypass(true);
          this.delay.setBypass(true);
          this.springReverb.setBypass(true);
          this.gatedReverb.setBypass(true);
          this.chorus.setBypass(false);
          this.chorus.setRate(0.85);
          this.chorus.setDepth(0.8);
          this.chorus.setMix(0.45);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.20);
          this.reverb.setDecay(2.2);
          this.tapeSat.setBypass(false);
          this.tapeSat.setDrive(0.25);
          this.tapeSat.setWarmth(0.70);
          break;

        case "synthesizer_you_vocal":
        case "slapback_vocal":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.springReverb.setBypass(true);
          this.gatedReverb.setBypass(true);
          this.slapback.setBypass(false);
          this.slapback.setDelayTime(0.095);
          this.slapback.setTone(3200);
          this.slapback.setMix(0.40);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.10);
          this.tapeSat.setBypass(false);
          this.tapeSat.setDrive(0.35);
          break;

        case "synthesizer_you_gated":
        case "gated_snare_room":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.slapback.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(true);
          this.springReverb.setBypass(true);
          this.gatedReverb.setBypass(false);
          this.gatedReverb.setGateTime(180);
          this.gatedReverb.setMix(0.50);
          this.tapeSat.setBypass(false);
          this.tapeSat.setDrive(0.40);
          break;

        case "whitney_ballad":
        case "foster_ballad":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.chorus.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.15);
          this.reverb.setDecay(2.0);
          this.masterEq.setLowGain(1.0);
          this.masterEq.setHighGain(2.2);
          break;

        case "rooftop_cathedral":
        case "dx7_ep1":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.flanger.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.slapback.setBypass(true);
          this.springReverb.setBypass(true);
          this.gatedReverb.setBypass(true);
          this.tapeSat.setBypass(true);
          this.chorus.setBypass(false);
          this.chorus.setRate(0.65);
          this.chorus.setDepth(1.0);
          this.chorus.setMix(0.65);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.35);
          this.reverb.setDecay(2.1);
          this.masterEq.setLowGain(1.0);
          this.masterEq.setHighGain(1.8);
          break;

        case "locked_out_heaven":
          // 80s Police / New-Wave Pop-Rock ("Locked Out of Heaven" — 144 BPM)
          this.setPresetTrim(1.0);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.flanger.setBypass(true);
          this.rotary.setBypass(true);
          this.slapback.setBypass(true);
          this.springReverb.setBypass(true);
          this.gatedReverb.setBypass(true);
          this.tapeSat.setBypass(true);
          this.tube.setBypass(false);
          this.tube.setDrive(0.18);
          this.tube.setMix(0.24);
          this.tube.setTone(5200);
          this.chorus.setBypass(false);
          this.chorus.setRate(0.78);
          this.chorus.setDepth(0.72);
          this.chorus.setMix(0.42);
          this.delay.setBypass(false);
          this.delay.setTime(0.208);
          this.delay.setFeedback(0.22);
          this.delay.setMix(0.18);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.24);
          this.reverb.setDecay(1.55);
          this.masterEq.setLowGain(1.5);
          this.masterEq.setHighGain(2.0);
          break;

        case "triton_ep":
        case "rnb_ep":
        case "triton_dyno_ep":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.10);
          this.reverb.setDecay(1.5);
          break;

        case "distortion_guitar":
        case "overdriven_guitar":
          this.setPresetTrim(1.0);
          this.tube.setBypass(false);
          this.tube.setDrive(0.20);
          this.tube.setMix(0.30);
          this.tube.setTone(4200);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.12);
          this.reverb.setDecay(1.5);
          break;

        case "rock_lead":
        case "shreddage_lead_guitar":
          this.setPresetTrim(1.0);
          this.tube.setBypass(false);
          this.tube.setDrive(0.50);
          this.tube.setMix(0.55);
          this.tube.setTone(5000);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.12);
          this.reverb.setDecay(1.5);
          break;

        case "m1_organ":
        case "m1_rock_organ":
        case "drawbar_organ":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.chorus.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.12);
          this.reverb.setDecay(1.6);
          break;

        case "warm_strings":
        case "triton_warm_strings":
        case "string_ensemble_1":
        case "m1_universe":
        case "m1_choir":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.chorus.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.15);
          this.reverb.setDecay(2.0);
          break;

        case "synth_lead":
        case "fat_brass_horns":
        case "brass_section":
        case "m1_fresh_air":
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.chorus.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.12);
          this.reverb.setDecay(1.5);
          break;

        case "grand": // Studio Concert Grand Piano
          this.setPresetTrim(1.0);
          this.pianoAcoustics?.setBypass(false);
          this.pianoAcoustics?.setSympatheticResonance?.(0.35);
          this.pianoAcoustics?.setSoundboardBloom?.(0.45);
          this.reverb.setBypass(false);
          this.reverb.setMix(0.16);
          this.reverb.setDecay(1.8);
          this.masterEq.setLowGain(0.8);
          this.masterEq.setMidGain(0.0);
          this.masterEq.setHighGain(1.4);
          break;

        default: // Acoustic Concert Grand Piano
          this.setPresetTrim(1.0);
          this.tube.setBypass(true);
          this.autopan.setBypass(true);
          this.phaser.setBypass(true);
          this.chorus.setBypass(true);
          this.rotary.setBypass(true);
          this.delay.setBypass(true);
          this.reverb.setBypass(true);
          this.reverb.setMix(0.12);
          this.reverb.setDecay(1.6);
          this.masterEq.setLowGain(1.0);
          this.masterEq.setHighGain(1.8);
          break;
      }
  }
}
