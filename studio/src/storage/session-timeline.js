// @ts-check
/**
 * Lightweight local session activity timeline.
 * Stores the latest 100 control-plane events for live-gig troubleshooting.
 */

export const SESSION_TIMELINE_KEY = "soundgig_session_timeline_v1";

let sequence = 0;

export function getSessionTimeline() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_TIMELINE_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((entry) => entry && typeof entry === "object" && typeof entry.ts === "string")
      : [];
  } catch {
    return [];
  }
}

export function recordSessionEvent(type, message, meta = {}) {
  const entry = {
    id: `${Date.now()}-${sequence++}`,
    ts: new Date().toISOString(),
    type: String(type || "info"),
    message: String(message || ""),
    meta: meta && typeof meta === "object" ? meta : {},
  };
  try {
    const next = [entry, ...getSessionTimeline()].slice(0, 100);
    localStorage.setItem(SESSION_TIMELINE_KEY, JSON.stringify(next));
  } catch {}
  try {
    window.dispatchEvent(
      new CustomEvent("soundgig-session-event", { detail: entry }),
    );
  } catch {}
  return entry;
}

export function clearSessionTimeline() {
  try {
    localStorage.removeItem(SESSION_TIMELINE_KEY);
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent("soundgig-session-timeline-cleared"));
  } catch {}
}

export function exportSessionTimeline() {
  return {
    schema: "soundgig-session-timeline-v1",
    exportedAt: new Date().toISOString(),
    events: getSessionTimeline(),
  };
}
