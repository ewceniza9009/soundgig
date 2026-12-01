/**
 * SoundGig Studio — Multi-Layer UI Pure Formatting, Classification & Scene Helpers
 * Extracted from multi-layer-ui.js (B5 / M-3) with zero audio/routing changes.
 */

import { LAYER_FX_OPTIONS } from "../../audio/native-pcm-engine.js";
import { escapeHtml, escapeAttr } from "../../utils/escape-html.js";

export const gainToDb = (gain) => {
  if (gain === undefined || gain === null || gain <= 0.001) return "-inf dB";
  const db = 20 * Math.log10(gain);
  return `${db >= 0 ? "+" : ""}${db.toFixed(1)} dB`;
};

export const gainToPct = (g) =>
  Math.max(0, Math.min(100, Math.round(((g ?? 1.0) / 1.5) * 100)));

export const macroToPct = (m) =>
  Math.max(0, Math.min(100, Math.round((m ?? 0.5) * 100)));

const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];

export const midiName = (m) =>
  NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);

export const fxOptionsHTML = (selectedIx) => {
  const fxList = Object.values(LAYER_FX_OPTIONS);
  const fxCats = [];
  fxList.forEach((f) => {
    const cat = f.category || "General FX";
    if (!fxCats.includes(cat)) fxCats.push(cat);
  });
  fxCats.sort((a, b) =>
    a.includes("Synthesizer You") ? -1 : b.includes("Synthesizer You") ? 1 : 0,
  );
  return fxCats
    .map(
      (cat) => `
    <optgroup label="${escapeAttr(cat.toUpperCase())}">
      ${fxList
        .filter((f) => (f.category || "General FX") === cat)
        .map(
          (f) => `
        <option value="${escapeAttr(f.id)}" ${selectedIx === f.id ? "selected" : ""}>
          ${escapeHtml(f.name)}
        </option>
      `,
        )
        .join("")}
    </optgroup>
  `,
    )
    .join("");
};

export const isPadTimbre = (instKey, name = "") => {
  if (!instKey && !name) return false;
  const text = `${instKey || ""} ${name || ""}`.toLowerCase();
  return (
    text.includes("pad") ||
    text.includes("ambient") ||
    text.includes("swell") ||
    text.includes("shimmer") ||
    text.includes("universe") ||
    text.includes("fantasia") ||
    text.includes("choir") ||
    text.includes("strings") ||
    text.includes("air")
  );
};

export const padQuickOptionsHTML = (selectedInst) => {
  return `
    <option value="" disabled ${!selectedInst ? "selected" : ""}>Quick Pad Presets...</option>
    <optgroup label="WARM WORSHIP & AMBIENT PADS">
      <option value="roland_sc55_warm_pad" ${selectedInst === "roland_sc55_warm_pad" ? "selected" : ""}>Roland SC-55 Warm Pad</option>
      <option value="m1_universe" ${selectedInst === "m1_universe" ? "selected" : ""}>Korg M1 Universe (Celestial)</option>
      <option value="x5d_solar_flare" ${selectedInst === "x5d_solar_flare" ? "selected" : ""}>X5D Solar Flare (Warm Swell)</option>
      <option value="x5d_ancient_sun" ${selectedInst === "x5d_ancient_sun" ? "selected" : ""}>X5D Ancient Sun (Ambient Pad)</option>
      <option value="va:A051" ${selectedInst === "va:A051" ? "selected" : ""}>Deep Ambient Sine (VA Synth)</option>
      <option value="va:A016" ${selectedInst === "va:A016" ? "selected" : ""}>Pop Synth Pad (VA Synth)</option>
      <option value="sy_chorus_swell" ${selectedInst === "sy_chorus_swell" ? "selected" : ""}>Juno Chorus Pad Swell</option>
    </optgroup>
    <optgroup label="SHIMMER, AIR & CHORAL TEXTURES">
      <option value="x5d_moonstone" ${selectedInst === "x5d_moonstone" ? "selected" : ""}>X5D Moonstone (Shimmer)</option>
      <option value="x5d_ariana" ${selectedInst === "x5d_ariana" ? "selected" : ""}>X5D Ariana (Vocal Air Pad)</option>
      <option value="roland_d50_fantasia" ${selectedInst === "roland_d50_fantasia" ? "selected" : ""}>Roland D-50 Fantasia</option>
      <option value="va:A018" ${selectedInst === "va:A018" ? "selected" : ""}>Icy Piano Pad (VA Synth)</option>
      <option value="string_ensemble_1" ${selectedInst === "string_ensemble_1" ? "selected" : ""}>Triton Stereo Strings Swell</option>
      <option value="choir_aahs" ${selectedInst === "choir_aahs" ? "selected" : ""}>Cathedral Choir Aahs</option>
      <option value="angelic_choir" ${selectedInst === "angelic_choir" ? "selected" : ""}>Angelic Worship Choir</option>
    </optgroup>
    <option value="__browse_all__">Browse All 30+ Pads in Modal...</option>
  `;
};

export const captureLayerScene = (engine, idx) => ({
  name: `Scene ${idx + 1}`,
  gains: engine.layers.map((l) => l.gain),
  enabled: engine.layers.map((l) => !!l.enabled),
  octs: engine.layers.map((l) => l.oct || 0),
  pans: engine.layers.map((l) => l.pan || 0),
  fxs: engine.layers.map((l) => l.fx || "clean"),
  eqs: engine.layers.map((l) => (l.eq ? { ...l.eq } : null)),
  comps: engine.layers.map((l) => (l.comp ? { ...l.comp } : null)),
  sendAs: engine.layers.map((l) => l.reverbSendA ?? 0.35),
  sendBs: engine.layers.map((l) => l.reverbSendB ?? 0.2),
  macros: {
    ...(engine.macros || {
      swell: 0.35,
      shimmer: 0.2,
      tone: 0.5,
      pad: 0.5,
    }),
  },
});
