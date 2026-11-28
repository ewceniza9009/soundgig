/**
 * shimmer-fx-processor.js
 * An AudioWorklet processor that implements a granular pitch shifter (+12 semitones)
 * mixed with a lush reverberation to create an angelic "Shimmer" effect.
 */

class ShimmerFxProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sampleRate = 44100; // Will adapt to context, just default
    
    // Granular pitch shift parameters
    this.pitchRatio = 2.0; // +1 octave
    this.grainSizeMs = 60;
    this.overlap = 0.5;
    
    // Allocate buffer for 1 second max
    this.bufferSize = 48000; 
    this.bufferL = new Float32Array(this.bufferSize);
    this.bufferR = new Float32Array(this.bufferSize);
    this.writePointer = 0;
    
    this.grains = [
      this.createGrain(),
      this.createGrain()
    ];
    // Offset second grain by half the grain size
    this.grains[1].phase = 0.5;

    // Simple feedback/reverb state
    this.feedback = 0.6;
    this.mix = 0.5;

    this.port.onmessage = (e) => {
      if (e.data.type === "setMix") {
        this.mix = Math.max(0, Math.min(1, e.data.value));
      }
    };
  }

  createGrain() {
    return {
      phase: 0,
      readPointer: 0
    };
  }

  process(inputs, outputs, _parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input[0] || !output || !output[0]) return true;
    
    const inL = input[0];
    const inR = input[1] || input[0]; // mono fallback
    const outL = output[0];
    const outR = output[1] || output[0];
    
    const sr = typeof sampleRate !== "undefined" ? sampleRate : 44100;
    const grainFrames = Math.floor((this.grainSizeMs / 1000) * sr);
    const phaseInc = 1 / grainFrames;

    for (let i = 0; i < inL.length; i++) {
      // 1. Write to delay buffer (with soft-clipped feedback from previous wet sample)
      const fbL = Math.tanh((this.prevWetL || 0) * this.feedback);
      const fbR = Math.tanh((this.prevWetR || 0) * this.feedback);
      this.bufferL[this.writePointer] = inL[i] + fbL;
      this.bufferR[this.writePointer] = inR[i] + fbR;
      
      let sumL = 0;
      let sumR = 0;

      // 2. Process Granular Pitch Shift (+1 octave forward via shrinking causal delay)
      // Since writePointer advances by +1/sample and delaySamples shrinks by -(pitchRatio-1)/sample,
      // readPos = writePointer - delaySamples advances at +pitchRatio (+2.0 = +1 octave forward).
      const maxDelay = grainFrames * (this.pitchRatio - 1.0);
      for (let g = 0; g < this.grains.length; g++) {
        const grain = this.grains[g];
        
        // Hann window envelope (two grains 180 deg out of phase sum to 1.0 COLA)
        const window = 0.5 * (1 - Math.cos(2 * Math.PI * grain.phase));
        
        // Causal fractional read position with linear interpolation
        const delaySamples = (1.0 - grain.phase) * maxDelay;
        let readPos = this.writePointer - delaySamples;
        while (readPos < 0) readPos += this.bufferSize;
        const idx0 = Math.floor(readPos) % this.bufferSize;
        const idx1 = (idx0 + 1) % this.bufferSize;
        const frac = readPos - Math.floor(readPos);

        const sL = this.bufferL[idx0] + (this.bufferL[idx1] - this.bufferL[idx0]) * frac;
        const sR = this.bufferR[idx0] + (this.bufferR[idx1] - this.bufferR[idx0]) * frac;
        
        sumL += sL * window;
        sumR += sR * window;
        
        // Advance grain phase
        grain.phase += phaseInc;
        if (grain.phase >= 1.0) {
          grain.phase -= 1.0;
        }
      }

      // 3. Mix and output
      this.prevWetL = sumL;
      this.prevWetR = sumR;
      const oL = (inL[i] * (1 - this.mix)) + (sumL * this.mix);
      const oR = (inR[i] * (1 - this.mix)) + (sumR * this.mix);
      outL[i] = oL;
      outR[i] = oR;
      
      this.writePointer = (this.writePointer + 1) % this.bufferSize;
    }

    return true;
  }
}

if (typeof globalThis.registerProcessor === "function" && !globalThis.__soundgigShimmerRegistered) {
  globalThis.__soundgigShimmerRegistered = true;
  registerProcessor("shimmer-fx-processor", ShimmerFxProcessor);
}
if (typeof globalThis !== "undefined") {
  globalThis.ShimmerFxProcessor = ShimmerFxProcessor;
}
