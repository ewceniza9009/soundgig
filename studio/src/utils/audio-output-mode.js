/**
 * Explains the native audio sharing mode to the performer.
 *
 * Oboe first asks for Exclusive output and silently falls back to Shared when the
 * device or another app refuses it. Shared is the safe choice (you still hear
 * sound) but costs a few ms, so the latency popover should say so.
 *
 * @param {string | null | undefined} audioDevice Telemetry `audioDevice` label.
 * @returns {string | null} Human-readable note, or null when nothing to report.
 */
export function describeOutputMode(audioDevice) {
  const label = String(audioDevice || "");
  if (/\(shared\)/i.test(label)) {
    return "Shared (fallback) — a few ms higher latency. Close other audio apps to regain Exclusive.";
  }
  if (/\(exclusive\)/i.test(label)) {
    return "Exclusive (lowest latency)";
  }
  return null;
}
