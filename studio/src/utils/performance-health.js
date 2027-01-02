// @ts-check
/**
 * Pure Performance Health snapshot builder.
 * Kept dependency-free so dashboard behavior can be tested without native/MIDI boot.
 */

/**
 * @param {{
 *   telemetry?: Record<string, any> | null,
 *   context?: Record<string, any>,
 *   batteryLevel?: number | null,
 *   crashLog?: Array<{ msg?: string, ts?: string }>,
 *   nativeMode?: boolean,
 *   currentSink?: string,
 *   selectedMidiOutputs?: unknown[],
 *   batterySaverEnabled?: boolean,
 * }} [opts]
 */
export function buildHealthSnapshot({
  telemetry = null,
  context = {},
  batteryLevel = null,
  crashLog = [],
  nativeMode = false,
  currentSink = "",
  selectedMidiOutputs = [],
  batterySaverEnabled = false,
} = {}) {
  const t = telemetry || {};
  const loadedBanks = Number(t.loadedBanks) || 0;
  const totalBanks = Number(t.totalBanks) || 364;
  const missingBanks = Math.max(0, totalBanks - loadedBanks);
  const crash = Array.isArray(crashLog) ? crashLog[crashLog.length - 1] : null;
  return {
    mode: nativeMode ? "NATIVE RUST" : "WEB AUDIO",
    output: t.audioDevice || currentSink || "System default",
    sharing: t.sharingMode || "—",
    latency: typeof t.latencyMs === "number" ? `${t.latencyMs.toFixed(1)} ms` : "—",
    xruns: Number(t.xrunCount) || 0,
    render: typeof t.renderUs === "number" ? `${t.renderUs.toFixed(1)} µs` : "—",
    voices: `${Number(t.activeVoices) || 0}/64`,
    ram: typeof t.ramMb === "number" ? `${Math.round(t.ramMb)} MB` : "—",
    banks: `${loadedBanks}/${totalBanks} cached`,
    missingBanks,
    patch: t.patchLoading || t.loading
      ? "LOADING"
      : t.patchLoadError
        ? "LOAD ERROR"
        : context.patchName || "READY",
    patchError: typeof t.patchLoadError === "string" ? t.patchLoadError : "",
    midi:
      t.midiConnected === true
        ? t.midiTitle || "MIDI connected"
        : selectedMidiOutputs.length > 0
          ? "MIDI output selected"
          : "MIDI not connected",
    batterySaver: batterySaverEnabled ? "ON" : "OFF",
    battery:
      typeof batteryLevel === "number"
        ? `${Math.round(batteryLevel * 100)}%`
        : "—",
    crash: crash?.msg || "No recent crash",
    crashTs: crash?.ts || "",
    rig: context.rig || "—",
  };
}
