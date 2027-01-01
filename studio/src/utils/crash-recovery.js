// @ts-check
/**
 * Pure crash-recovery summary builder.
 * Keeps report formatting testable without booting the app or native audio.
 */

export function buildCrashRecoverySummary(
  restoredSession = null,
  setlistCount = 0,
  missingAssets = [],
) {
  const s = restoredSession || {};
  const enabledLayers = Array.isArray(s.layers)
    ? s.layers.filter((l) => l?.enabled).length
    : 0;
  return {
    sound:
      s.activeCombiName ||
      s.activeSingleInst ||
      s.activeTritonVaProgId ||
      "Current sound",
    layers: enabledLayers,
    split: s.split?.enabled ? `ON · ${s.split.pointMidi ?? "?"}` : "OFF",
    setlistCount,
    missingAssets: Array.isArray(missingAssets) ? missingAssets : [],
  };
}
