/**
 * Turns raw native control-plane errors into messages a performer can act on.
 */

const COMMAND_LABELS = {
  sg_sync_patch: "Patch sync failed",
  sg_sync_fx: "FX sync failed",
  sg_set_audio_device: "Audio device switch failed",
  sg_set_midi_device: "MIDI device switch failed",
  sg_recorder_toggle: "Recorder action failed",
};

const BANK_LOAD_ERRORS = new Set([
  "async_patch_load_failed",
  "patch_load_failed",
  "native_sync_patch_rejected",
]);

const MAX_LEN = 160;

/**
 * @param {string} cmd
 * @param {unknown} error
 * @returns {string}
 */
export function describeBridgeError(cmd, error) {
  const raw = error ? String(error) : "";
  if (cmd === "sg_sync_patch" && BANK_LOAD_ERRORS.has(raw)) {
    return "Couldn't load this sound — its bank is missing or damaged. Open License → Soundbank Library and tap Repair.";
  }
  const prefix = COMMAND_LABELS[cmd] || "Audio command failed";
  return raw ? `${prefix}: ${raw}`.slice(0, MAX_LEN) : prefix;
}
