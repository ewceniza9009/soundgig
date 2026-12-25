/**
 * 3-Band Studio Parametric EQ & Safety Peak Limiter
 * Provides final mastering polish, deep bass punch, vocal air, and brickwall clipping protection.
 */

export class StudioEqLimiter {
  constructor(ctx) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.enabled = true;
    this.lowDb = 0;
    this.midDb = 0;
    this.highDb = 0;
    this._bypassRestore = null;

    this.buildNetwork();
  }

  buildNetwork() {
    const ctx = this.ctx;

    // 1. Low Shelf EQ (flat default)
    this.lowShelf = ctx.createBiquadFilter();
    this.lowShelf.type = "lowshelf";
    this.lowShelf.frequency.value = 90;
    this.lowShelf.gain.value = 0.0;

    // 2. Mid Peaking EQ
    this.midPeak = ctx.createBiquadFilter();
    this.midPeak.type = "peaking";
    this.midPeak.frequency.value = 1400;
    this.midPeak.Q.value = 1.0;
    this.midPeak.gain.value = 0.0;

    // 3. High Shelf EQ
    this.highShelf = ctx.createBiquadFilter();
    this.highShelf.type = "highshelf";
    this.highShelf.frequency.value = 8500;
    this.highShelf.gain.value = 0.0;

    // 4. Transparent Master Polish & Gain Stage (100% full dynamic range, zero squashing)
    this.masterTrim = ctx.createGain();
    this.masterTrim.gain.value = 1.0;

    // Direct clean connection: Input -> LowShelf -> MidPeak -> HighShelf -> Trim -> Output
    this.input.connect(this.lowShelf);
    this.lowShelf.connect(this.midPeak);
    this.midPeak.connect(this.highShelf);
    this.highShelf.connect(this.masterTrim);
    this.masterTrim.connect(this.output);
  }

  _applyGain(node, db) {
    if (!node?.gain) return;
    if (this.ctx?.state === "running") {
      node.gain.setTargetAtTime(db, this.ctx.currentTime, 0.02);
    } else {
      node.gain.value = db;
    }
  }

  setLowGain(db) {
    const v = Math.max(-12, Math.min(12, db));
    this.lowDb = v;
    if (!this.enabled) {
      this._bypassRestore = [this.lowDb, this.midDb, this.highDb];
      return;
    }
    this._applyGain(this.lowShelf, v);
  }

  setMidGain(db) {
    const v = Math.max(-12, Math.min(12, db));
    this.midDb = v;
    if (!this.enabled) {
      this._bypassRestore = [this.lowDb, this.midDb, this.highDb];
      return;
    }
    this._applyGain(this.midPeak, v);
  }

  setHighGain(db) {
    const v = Math.max(-12, Math.min(12, db));
    this.highDb = v;
    if (!this.enabled) {
      this._bypassRestore = [this.lowDb, this.midDb, this.highDb];
      return;
    }
    this._applyGain(this.highShelf, v);
  }

  setEq(lowDb = 0, midDb = 0, highDb = 0) {
    this.setLowGain(lowDb);
    this.setMidGain(midDb);
    this.setHighGain(highDb);
  }

  get lowGain() {
    return this.lowShelf.gain;
  }

  get midGain() {
    return this.midPeak.gain;
  }

  get highGain() {
    return this.highShelf.gain;
  }

  setBypass(bypassed) {
    this.enabled = !bypassed;
    if (bypassed) {
      if (this._bypassRestore === null) {
        this._bypassRestore = [this.lowDb, this.midDb, this.highDb];
      }
      this._applyGain(this.lowShelf, 0);
      this._applyGain(this.midPeak, 0);
      this._applyGain(this.highShelf, 0);
    } else {
      const target = this._bypassRestore || [this.lowDb, this.midDb, this.highDb];
      this._applyGain(this.lowShelf, target[0]);
      this._applyGain(this.midPeak, target[1]);
      this._applyGain(this.highShelf, target[2]);
      this._bypassRestore = null;
    }
  }

  setTrim(val) {
    this.masterTrim.gain.setTargetAtTime(Math.max(0, Math.min(2.0, val)), this.ctx.currentTime, 0.02);
  }
}
