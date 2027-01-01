// @ts-check
/** Build a compact, explicit summary before recalling a saved performance state. */

function activeLayers(snapshot) {
  if (!Array.isArray(snapshot?.layers)) return [];
  return snapshot.layers
    .filter((layer) => layer?.enabled)
    .map((layer) => layer.name || layer.inst || "Unnamed layer");
}

function activeFx(snapshot) {
  return Object.entries(snapshot?.effects || {})
    .filter(([, effect]) => effect?.enabled)
    .map(([name]) => name);
}

function modeName(snapshot) {
  if (snapshot?.isTritonVaMode || snapshot?.type === "triton_va") return snapshot.tritonProg?.name || snapshot.tritonProgId || "VA program";
  if (snapshot?.isCombiMode || snapshot?.type === "combi") return snapshot.name || snapshot.activeCombiId || "Combi";
  if (snapshot?.isSplitMode || snapshot?.split?.enabled) return "Split";
  return snapshot?.name || snapshot?.activeSingleInst || "Single patch";
}

export function buildRigChangePreview(current = {}, target = {}) {
  const currentLayers = activeLayers(current);
  const nextLayers = activeLayers(target);
  const currentSplit = Boolean(current.isSplitMode || current.split?.enabled);
  const nextSplit = Boolean(target.isSplitMode || target.split?.enabled);
  const currentPoint = current.splitPointMidi ?? current.split?.pointMidi;
  const nextPoint = target.splitPointMidi ?? target.split?.pointMidi;
  const currentFx = activeFx(current.fxSnapshot);
  const nextFx = activeFx(target.fxSnapshot);
  const sameLayers = currentLayers.join("\u0000") === nextLayers.join("\u0000");
  const sameFx = currentFx.join("\u0000") === nextFx.join("\u0000");
  const currentTranspose = current.masterOctave ?? 0;
  const nextTranspose = target.masterOctave ?? 0;
  const currentVolume = current.masterVolumePct;
  const nextVolume = target.masterVolumePct;
  const soundChanged = modeName(current) !== modeName(target);
  const splitChanged = currentSplit !== nextSplit || (currentSplit && currentPoint !== nextPoint);
  const rows = [
    `SOUND: ${soundChanged ? `${modeName(current)} → ${modeName(target)}` : "No change"}`,
    `LAYERS: ${sameLayers ? "No change" : `${currentLayers.join(" + ") || "None"} → ${nextLayers.join(" + ") || "None"}`}`,
    splitChanged
      ? `SPLIT: ${currentSplit ? `ON at MIDI ${currentPoint ?? "?"}` : "OFF"} → ${nextSplit ? `ON at MIDI ${nextPoint ?? "?"} (lower 0–${Math.max(0, (nextPoint ?? 1) - 1)}, upper ${nextPoint ?? "?"}–127)` : "OFF"}`
      : "SPLIT: No change",
    `FX: ${sameFx ? "No change" : `${currentFx.join(", ") || "None"} → ${nextFx.join(", ") || "None"}`}`,
    `TRANSPOSE: ${currentTranspose === nextTranspose ? "No change" : `${currentTranspose} → ${nextTranspose} octaves`}`,
    `MASTER VOLUME: ${currentVolume === nextVolume ? "No change" : `${currentVolume ?? "No change"}${currentVolume === undefined ? "" : "%"} → ${nextVolume ?? "No change"}${nextVolume === undefined ? "" : "%"}`}`,
  ];
  return rows.join("\n");
}

export function getMissingRigReferences(snapshot = {}, catalogs = {}) {
  const missing = [];
  if (snapshot.activeCombiId && catalogs.combis && !catalogs.combis[snapshot.activeCombiId]) {
    missing.push(`Combi: ${snapshot.activeCombiId}`);
  }
  if (snapshot.tritonProgId && catalogs.programs && !catalogs.programs.has(snapshot.tritonProgId)) {
    missing.push(`Program: ${snapshot.tritonProgId}`);
  }
  for (const layer of snapshot.layers || []) {
    if (layer?.enabled && layer.inst && catalogs.instruments && !catalogs.instruments[layer.inst]) {
      missing.push(`Layer: ${layer.name || layer.inst} (${layer.inst})`);
    }
  }
  return missing;
}
