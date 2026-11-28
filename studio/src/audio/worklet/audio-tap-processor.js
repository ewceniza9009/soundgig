/**
 * WILSONIX MIDIKEY Elite - Master Bus Audio Tap Processor
 * AudioWorkletProcessor that taps the master signal and copies it into a
 * lock-free SharedArrayBuffer ring buffer so lossless capture runs entirely on
 * the audio render thread. Replaces the ScriptProcessorNode tap, which forced
 * the master graph through the main thread and caused jitter/dropout hiss
 * while recording live takes.
 *
 * Header layout: [0]=readPtr (drained on main thread), [1]=writePtr,
 * [2]=overflow counter, [3]=reserved.
 */

class WilsonixAudioTapProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const sab = options?.processorOptions?.sharedBuffer;
    this.hasSAB = !!(sab && typeof SharedArrayBuffer !== "undefined" && sab instanceof SharedArrayBuffer);
    if (this.hasSAB) {
      this.header = new Int32Array(sab, 0, 4);
      this.payload = new Float32Array(sab, 16, (sab.byteLength - 16) / 4);
    }
  }

  process(inputs, _outputs) {
    if (!this.hasSAB) return true;
    const input = inputs[0];
    if (!input || input.length < 2) return true;
    const L = input[0];
    const R = input[1];
    if (!L || !R) return true;

    const n = L.length;
    const h = this.header;
    const p = this.payload;
    const cap = p.length;

    const r = Atomics.load(h, 0);
    let w = Atomics.load(h, 1);
    const used = (w - r + cap) % cap;
    // Leave at least 2 floats between writePtr and readPtr so full != empty
    const freeFloats = Math.max(0, cap - 2 - used);
    const maxFrames = Math.floor(freeFloats / 2);
    const writeFrames = Math.min(n, maxFrames);

    if (writeFrames < n) {
      Atomics.add(h, 2, 1);
    }

    // Interleaved stereo write
    for (let i = 0; i < writeFrames; i++) {
      p[w] = L[i];
      p[w + 1] = R[i];
      w += 2;
      if (w >= cap) w = 0;
    }
    Atomics.store(h, 1, w);
    return true;
  }
}

registerProcessor("wilsonix-audio-tap", WilsonixAudioTapProcessor);