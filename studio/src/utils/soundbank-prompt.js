/**
 * One-time first-run hint for the Thin Installer APK, which ships only a few
 * starter sounds. Tells new users where to get the rest of the library.
 */

export const SOUNDBANK_HINT_STORAGE_KEY = "soundgig_soundbank_hint_shown";

/** Thin installs hold ~5 starter banks; a full library holds hundreds. */
const STARTER_ONLY_MAX_BANKS = 20;

/**
 * @param {{ installedCount?: number, downloading?: boolean, packs?: Record<string, unknown> } | null | undefined} status
 * @param {boolean} alreadyShown
 * @returns {boolean}
 */
export function shouldPromptSoundbankDownload(status, alreadyShown) {
  if (alreadyShown || !status) return false;
  if (status.downloading) return false;
  const installed = Number(status.installedCount);
  if (!Number.isFinite(installed) || installed >= STARTER_ONLY_MAX_BANKS) return false;
  const packCount = status.packs ? Object.keys(status.packs).length : 0;
  return packCount === 0;
}

export const SOUNDBANK_HINT_TEXT =
  "Only starter sounds are installed. Open License → Soundbank Library to download the full library (Wi-Fi recommended).";
