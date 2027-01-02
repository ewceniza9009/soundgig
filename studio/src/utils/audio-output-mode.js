/**
 * Explains the native audio sharing mode to the performer.
 *
 * Oboe first asks for Exclusive output and silently falls back to Shared when the
 * device or another app refuses it. Shared is the safe choice (you still hear
 * sound) but costs a few ms, so the latency popover should say so.
 *
 * @param {string | null | undefined} audioDevice Telemetry `audioDevice` label.
 * @param {{ audioFormat?: string, mmap?: boolean, audioRoute?: string } | null | undefined} [telemetry] Optional stream telemetry details.
 * @returns {string | null} Human-readable note, or null when nothing to report.
 */
export function describeOutputMode(audioDevice, telemetry = null) {
  const label = String(audioDevice || "");
  if (/\(shared\)/i.test(label)) {
    const route = telemetry?.audioRoute ? ` on ${telemetry.audioRoute}` : "";
    return `Shared (fallback)${route} — device HAL did not grant Exclusive; try 1× Burst mode or close other audio apps.`;
  }
  if (/\(exclusive\)/i.test(label)) {
    const fmt = telemetry?.audioFormat ? ` ${telemetry.audioFormat}` : "";
    const mmap = telemetry?.mmap === true ? "MMAP · " : "";
    return `Exclusive${fmt} (${mmap}lowest latency)`;
  }
  return null;
}
