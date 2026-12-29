// @ts-check
/**
 * Akord / FabFilter flat-matte SVG curve renderers for FX Rack & Easy Edit ADSR.
 * Zero glow halos, theme-aware colors (Dark & Light mode), deterministic geometry.
 */

const clamp = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

function palette(isLight) {
  return {
    grid: isLight ? "#e2e5f0" : "#262836",
    zero: isLight ? "#cbd5e1" : "#3a3d4e",
    stroke: isLight ? "#0f172a" : "#e8e9f0",
    muted: isLight ? "#64748b" : "#7c819a",
    blue: isLight ? "#0284c7" : "#3d82e0",
    blueFill: isLight ? "rgba(2, 132, 199, 0.2)" : "rgba(61, 130, 224, 0.26)",
    violet: isLight ? "#6d28d9" : "#8b6cf6",
    violetFill: isLight ? "rgba(109, 40, 217, 0.18)" : "rgba(139, 108, 246, 0.24)",
    amber: isLight ? "#b45309" : "#d49334",
    amberFill: isLight ? "rgba(180, 83, 9, 0.18)" : "rgba(212, 147, 52, 0.24)",
    green: isLight ? "#047857" : "#10b981",
    greenFill: isLight ? "rgba(4, 120, 87, 0.18)" : "rgba(16, 185, 129, 0.22)",
    cyan: isLight ? "#0e7490" : "#22d3ee",
    cyanFill: isLight ? "rgba(14, 116, 144, 0.18)" : "rgba(34, 211, 238, 0.22)",
    nodeStroke: isLight ? "#f8fafc" : "#16171f",
  };
}

/** Compressor Transfer Curve (Input dB -60..0 vs Output dB -60..0). */
export function renderCompressorCurveSvg({ threshold = -24, ratio = 4, makeup = 3, isLight = false, dragging = false } = {}) {
  const p = palette(isLight);
  const thr = clamp(threshold, -60, 0, -24);
  const rat = clamp(ratio, 1, 20, 4);
  const mk = clamp(makeup, 0, 18, 3);
  const w = 180;
  const h = 58;
  const pad = 6;
  const xOf = (db) => pad + ((db + 60) / 60) * (w - pad * 2);
  const yOf = (db) => h - pad - ((clamp(db, -60, 6, db) + 60) / 66) * (h - pad * 2);
  const pts = [];
  for (let i = 0; i <= 30; i++) {
    const inDb = -60 + i * 2;
    const knee = 8;
    let outDb;
    if (inDb <= thr - knee / 2) {
      outDb = inDb;
    } else if (inDb >= thr + knee / 2) {
      outDb = thr + (inDb - thr) / rat;
    } else {
      const t = (inDb - thr + knee / 2) / knee;
      outDb = inDb + ((1 / rat - 1) * knee * t * t) / 2;
    }
    outDb = clamp(outDb + mk, -60, 4, -60);
    pts.push(`${i === 0 ? "M" : "L"} ${xOf(inDb).toFixed(1)} ${yOf(outDb).toFixed(1)}`);
  }
  const curve = pts.join(" ");
  const fill = `${curve} L ${xOf(0).toFixed(1)} ${(h - pad).toFixed(1)} L ${xOf(-60).toFixed(1)} ${(h - pad).toFixed(1)} Z`;
  const tx = xOf(thr).toFixed(1);
  const ty = yOf(clamp(thr + mk, -60, 4, -24)).toFixed(1);
  return `
    <line x1="${pad}" y1="${(h / 2).toFixed(1)}" x2="${w - pad}" y2="${(h / 2).toFixed(1)}" stroke="${p.grid}" stroke-width="1"/>
    <line x1="${(w / 2).toFixed(1)}" y1="${pad}" x2="${(w / 2).toFixed(1)}" y2="${h - pad}" stroke="${p.grid}" stroke-width="1"/>
    <line x1="${xOf(-60).toFixed(1)}" y1="${yOf(-60).toFixed(1)}" x2="${xOf(0).toFixed(1)}" y2="${yOf(0).toFixed(1)}" stroke="${p.zero}" stroke-width="1" stroke-dasharray="3 3"/>
    <path d="${fill}" fill="${p.blueFill}"/>
    <path d="${curve}" fill="none" stroke="${p.stroke}" stroke-width="1.6" stroke-linecap="round"/>
    <circle data-comp-handle="1" cx="${tx}" cy="${ty}" r="${dragging ? 6 : 4.8}" fill="${p.blue}" stroke="${p.nodeStroke}" stroke-width="1.5"/>
  `;
}

/** Reverb decay envelope SVG (hall / shimmer / spring / gated). */
export function renderReverbEnvelopeSvg({
  mode = "hall",
  decay = 1.8,
  preDelayMs = 18,
  dampingHz = 4400,
  shimmerAmount = 0.35,
  gateHoldMs = 180,
  mix = 0.25,
  isLight = false,
} = {}) {
  const p = palette(isLight);
  const w = 180;
  const h = 54;
  const baseY = h - 6;
  const topY = 8;
  const amp = Math.max(0.28, clamp(mix, 0, 1, 0.25)) * (baseY - topY);
  const preW = mode === "hall" ? (clamp(preDelayMs, 0, 100, 18) / 100) * 34 : 4;
  const xStart = 6 + preW;
  const tailMax = w - xStart - 6;
  const col =
    mode === "shimmer" ? p.violet : mode === "spring" ? p.amber : mode === "gated" ? p.cyan : p.green;
  const fillCol =
    mode === "shimmer"
      ? p.violetFill
      : mode === "spring"
        ? p.amberFill
        : mode === "gated"
          ? p.cyanFill
          : p.greenFill;

  let path = "";
  let fill = "";
  let extra = "";
  let handleX = xStart;
  let handleY = baseY - amp;
  if (mode === "gated") {
    const holdW = (clamp(gateHoldMs, 80, 300, 180) / 300) * (tailMax * 0.85);
    const xEnd = xStart + holdW;
    handleX = xEnd;
    handleY = baseY - amp * 0.82;
    path = `M 6 ${baseY} L ${xStart.toFixed(1)} ${baseY} L ${xStart.toFixed(1)} ${(baseY - amp).toFixed(1)} L ${xEnd.toFixed(1)} ${(baseY - amp * 0.82).toFixed(1)} L ${(xEnd + 6).toFixed(1)} ${baseY} L ${w - 6} ${baseY}`;
    fill = `${path} Z`;
  } else {
    const normDecay = clamp(decay, 0.4, 7, 1.8) / 5.5;
    const dampNorm = clamp((dampingHz - 1000) / 11000, 0, 1, 0.31);
    const k = Math.max(1.2, 4.6 - normDecay * 3.1 - dampNorm * 0.6);
    const segs = 28;
    const pts = [`M 6 ${baseY}`, `L ${xStart.toFixed(1)} ${baseY}`, `L ${xStart.toFixed(1)} ${(baseY - amp).toFixed(1)}`];
    const shimPts = [];
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const x = xStart + t * tailMax;
      const env = Math.exp(-k * t) * (mode === "spring" ? 0.85 + 0.15 * Math.sin(t * 28) : 1);
      const y = baseY - amp * env;
      pts.push(`L ${x.toFixed(1)} ${y.toFixed(1)}`);
      if (i === 9) {
        handleX = x;
        handleY = y;
      }
      if (mode === "shimmer") {
        const sAmt = clamp(shimmerAmount, 0, 1, 0.35);
        const sEnv = env * (0.45 + 0.55 * sAmt) * (0.78 + 0.22 * Math.sin(t * 16 + 0.8));
        shimPts.push(`${i === 1 ? "M" : "L"} ${x.toFixed(1)} ${(baseY - amp * Math.min(1.08, sEnv * 1.12) - 4).toFixed(1)}`);
      }
    }
    path = pts.join(" ");
    fill = `${path} L ${w - 6} ${baseY} Z`;
    if (mode === "shimmer" && shimPts.length) {
      extra = `<path d="${shimPts.join(" ")}" fill="none" stroke="${p.cyan}" stroke-width="1.2" stroke-dasharray="3 2"/>`;
    }
    if (mode === "hall" && preW > 5) {
      extra = `<line x1="6" y1="${baseY - amp * 0.6}" x2="${xStart.toFixed(1)}" y2="${baseY - amp * 0.6}" stroke="${p.muted}" stroke-width="1" stroke-dasharray="2 2"/>`;
    }
  }
  return `
    <line x1="6" y1="${baseY}" x2="${w - 6}" y2="${baseY}" stroke="${p.zero}" stroke-width="1"/>
    <path d="${fill}" fill="${fillCol}"/>
    <path d="${path}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round"/>
    ${extra}
    <circle data-fx-handle="1" cx="${handleX.toFixed(1)}" cy="${handleY.toFixed(1)}" r="4.2" fill="${col}" stroke="${p.nodeStroke}" stroke-width="1.4"/>
  `;
}

/** Delay / Slapback alternating stereo echo tap decay bars SVG. */
export function renderDelayTapsSvg({ mix = 0.25, feedback = 0.45, division = 0.375, slapback = false, isLight = false } = {}) {
  const p = palette(isLight);
  const w = 180;
  const h = 54;
  const midY = h / 2;
  const taps = slapback ? 2 : 7;
  const spacing = slapback
    ? 22 + clamp(division, 0.065, 0.14, 0.095) * 420
    : 14 + clamp(division, 0.125, 1, 0.375) * 28;
  const fb = slapback ? 0.35 : clamp(feedback, 0, 0.85, 0.45);
  const ampMax = (h / 2 - 7) * Math.max(0.32, clamp(mix, 0, 1, 0.3));
  let bars = `<line x1="6" y1="${midY}" x2="${w - 6}" y2="${midY}" stroke="${p.zero}" stroke-width="1"/>`;
  // Dry spike
  bars += `<line x1="14" y1="${midY - (h / 2 - 8)}" x2="14" y2="${midY}" stroke="${p.stroke}" stroke-width="2.2" stroke-linecap="round"/>`;
  for (let i = 1; i <= taps; i++) {
    const x = 14 + i * spacing;
    if (x > w - 8) break;
    const mag = ampMax * Math.pow(fb, i - 1);
    const up = i % 2 === 1;
    const y2 = up ? midY - mag : midY + mag;
    const col = up ? p.blue : p.cyan;
    bars += `<line x1="${x.toFixed(1)}" y1="${midY}" x2="${x.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${col}" stroke-width="2.6" stroke-linecap="round"/>`;
    bars += `<circle cx="${x.toFixed(1)}" cy="${y2.toFixed(1)}" r="2" fill="${col}"/>`;
  }
  return bars;
}

/** Modulation LFO wave SVG (Auto-Pan, Chorus, Phaser, Tremolo). */
export function renderLfoWaveSvg({ rate = 1.4, depth = 0.6, mix = 0.5, mode = "chorus", isLight = false } = {}) {
  const p = palette(isLight);
  const w = 180;
  const h = 50;
  const midY = h / 2;
  const cycles = clamp(rate, 0.1, 10, 1.4) * (mode === "tremolo" ? 0.55 : mode === "phaser" ? 1.1 : 0.85);
  const amp = (h / 2 - 7) * clamp(depth, 0.1, 1, 0.6) * Math.max(0.35, clamp(mix, 0, 1, 0.5));
  const col = mode === "phaser" ? p.violet : mode === "tremolo" ? p.amber : mode === "autopan" ? p.cyan : p.blue;
  const fillCol =
    mode === "phaser" ? p.violetFill : mode === "tremolo" ? p.amberFill : mode === "autopan" ? p.cyanFill : p.blueFill;
  const segs = 40;
  const pts = [];
  const pts2 = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const x = 6 + t * (w - 12);
    const y = midY - Math.sin(t * Math.PI * 2 * Math.max(0.8, Math.min(5.5, cycles))) * amp;
    pts.push(`${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`);
    if (mode === "autopan" || mode === "chorus") {
      const y2 = midY - Math.sin(t * Math.PI * 2 * Math.max(0.8, Math.min(5.5, cycles)) + Math.PI * (mode === "autopan" ? 1 : 0.65)) * amp * 0.8;
      pts2.push(`${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y2.toFixed(1)}`);
    }
  }
  const path = pts.join(" ");
  const fill = `${path} L ${w - 6} ${midY} L 6 ${midY} Z`;
  const clampedCycles = Math.max(0.8, Math.min(5.5, cycles));
  const peakX = Math.max(14, Math.min(w - 14, 6 + (0.25 / clampedCycles) * (w - 12)));
  const peakY = midY - amp;
  return `
    <line x1="6" y1="${midY}" x2="${w - 6}" y2="${midY}" stroke="${p.zero}" stroke-width="1" stroke-dasharray="3 3"/>
    <path d="${fill}" fill="${fillCol}"/>
    <path d="${path}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linecap="round"/>
    ${pts2.length ? `<path d="${pts2.join(" ")}" fill="none" stroke="${p.muted}" stroke-width="1.1" stroke-dasharray="2 2"/>` : ""}
    <circle data-fx-handle="1" cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="4.2" fill="${col}" stroke="${p.nodeStroke}" stroke-width="1.4"/>
  `;
}

/** Saturation / Tube Drive soft-clip transfer curve SVG. */
export function renderSaturationCurveSvg({ drive = 0.35, warmth = 0.6, isLight = false } = {}) {
  const p = palette(isLight);
  const w = 180;
  const h = 54;
  const pad = 6;
  const k = 1 + clamp(drive, 0, 1, 0.35) * 4.2 + clamp(warmth, 0, 1, 0.5) * 0.8;
  const norm = Math.tanh(k);
  const pts = [];
  for (let i = 0; i <= 28; i++) {
    const t = i / 28;
    const xIn = -1 + t * 2;
    const yOut = Math.tanh(xIn * k) / norm;
    const px = pad + t * (w - pad * 2);
    const py = h / 2 - yOut * (h / 2 - pad);
    pts.push(`${i === 0 ? "M" : "L"} ${px.toFixed(1)} ${py.toFixed(1)}`);
  }
  const ht = 0.72;
  const hIn = -1 + ht * 2;
  const hOut = Math.tanh(hIn * k) / norm;
  const hx = pad + ht * (w - pad * 2);
  const hy = h / 2 - hOut * (h / 2 - pad);
  return `
    <line x1="${pad}" y1="${(h / 2).toFixed(1)}" x2="${w - pad}" y2="${(h / 2).toFixed(1)}" stroke="${p.grid}" stroke-width="1"/>
    <line x1="${(w / 2).toFixed(1)}" y1="${pad}" x2="${(w / 2).toFixed(1)}" y2="${h - pad}" stroke="${p.grid}" stroke-width="1"/>
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${pad}" stroke="${p.zero}" stroke-width="1" stroke-dasharray="3 3"/>
    <path d="${pts.join(" ")}" fill="none" stroke="${p.amber}" stroke-width="1.8" stroke-linecap="round"/>
    <circle data-fx-handle="1" cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="4.2" fill="${p.amber}" stroke="${p.nodeStroke}" stroke-width="1.4"/>
  `;
}

/** Easy Edit ADSR Envelope SVG. */
export function renderAdsrCurveSvg({ attack = 0.002, decay = 0.65, sustain = 0.72, release = 0.35, isLight = false } = {}) {
  const p = palette(isLight);
  const w = 240;
  const h = 58;
  const baseY = h - 7;
  const topY = 9;
  const span = w - 16;
  const aW = Math.max(4, Math.min(span * 0.28, (clamp(attack, 0.001, 1.5, 0.002) / 1.5) * span * 0.28));
  const dW = Math.max(10, Math.min(span * 0.28, (clamp(decay, 0.05, 4.0, 0.65) / 4.0) * span * 0.28));
  const rW = Math.max(10, Math.min(span * 0.28, (clamp(release, 0.05, 3.0, 0.35) / 3.0) * span * 0.28));
  const sLvl = clamp(sustain, 0, 1, 0.72);
  const sY = baseY - sLvl * (baseY - topY);
  const x0 = 8;
  const xA = x0 + aW;
  const xD = xA + dW;
  const xS = Math.max(xD + 16, w - 8 - rW);
  const xR = xS + rW;
  const path = `M ${x0} ${baseY} L ${xA.toFixed(1)} ${topY} L ${xD.toFixed(1)} ${sY.toFixed(1)} L ${xS.toFixed(1)} ${sY.toFixed(1)} L ${xR.toFixed(1)} ${baseY}`;
  const fill = `${path} Z`;
  return `
    <line x1="8" y1="${baseY}" x2="${w - 8}" y2="${baseY}" stroke="${p.zero}" stroke-width="1"/>
    <path d="${fill}" fill="${p.cyanFill}"/>
    <path d="${path}" fill="none" stroke="${p.cyan}" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="${xA.toFixed(1)}" cy="${topY}" r="3.2" fill="${p.cyan}" stroke="${p.nodeStroke}" stroke-width="1.2"/>
    <circle cx="${xD.toFixed(1)}" cy="${sY.toFixed(1)}" r="3.2" fill="${p.violet}" stroke="${p.nodeStroke}" stroke-width="1.2"/>
    <circle cx="${xS.toFixed(1)}" cy="${sY.toFixed(1)}" r="3.2" fill="${p.amber}" stroke="${p.nodeStroke}" stroke-width="1.2"/>
  `;
}
