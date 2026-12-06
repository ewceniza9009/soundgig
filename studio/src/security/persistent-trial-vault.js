// @ts-check
/**
 * Native-vault compatibility adapter.
 *
 * The 30-day trial anchor and signed .sglic are stored by the OS-native vault
 * (DPAPI on Windows, Android Keystore on Android). This module keeps the old
 * load/save surface so callers can read a diagnostic mirror, but the WebView can
 * no longer write entitlement state.
 */

import { rustBridge } from "../audio/rust-native-bridge.js";

export const isNativeAndroid = () =>
  typeof window !== "undefined" && !!/** @type {any} */ (window).__SOUNDGIG_ANDROID__;

export const isTauriDesktop = () =>
  typeof window !== "undefined" && !!/** @type {any} */ (window).__TAURI_INTERNALS__;

export async function loadPersistentTrialVault() {
  const status = await rustBridge._invoke("get_entitlement");
  if (!status || typeof status !== "object") return null;
  return JSON.stringify({
    version: 1,
    trialStartedUnix: status.trialStartedUnix ?? null,
    lastSeenUnix: status.lastSeenUnix ?? null,
    source: "native-vault",
  });
}

export async function savePersistentTrialVault(_payload) {
  // Intentionally inert: the browser no longer owns the vault.
  return true;
}
