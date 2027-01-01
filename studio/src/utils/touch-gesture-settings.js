// @ts-check
export const TOUCH_GESTURE_STORAGE_KEY = "soundgig_touch_gestures_v1";

const DEFAULTS = Object.freeze({
  mediaSwipe: true,
  setlistSwipe: true,
  keybedPan: true,
});

export function getTouchGestureSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TOUCH_GESTURE_STORAGE_KEY) || "{}");
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

export function isTouchGestureEnabled(id) {
  return getTouchGestureSettings()[id] !== false;
}

export function setTouchGestureEnabled(id, enabled) {
  const settings = getTouchGestureSettings();
  settings[id] = !!enabled;
  try {
    localStorage.setItem(TOUCH_GESTURE_STORAGE_KEY, JSON.stringify(settings));
  } catch {}
  return settings[id];
}
