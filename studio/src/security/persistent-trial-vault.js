import { rustBridge } from "../audio/rust-native-bridge.js";

/**
 * Multi-Platform Persistent Trial Anchor Storage.
 *
 * Persists trial data outside the application's volatile sandbox so that
 * uninstalling and reinstalling the app on Android or Desktop does NOT
 * reset the 30-day trial back to 30 days.
 *
 * Platforms:
 * 1. Desktop (Tauri / Windows):
 *    - %USERPROFILE%\.soundgig_vault.dat
 *    - %LOCALAPPDATA%\SoundGig\.sys_vault.bin
 *    - %PROGRAMDATA%\SoundGig\.sys_vault.bin
 *    These survive NSIS uninstallation of the app.
 *
 * 2. Android (Capacitor):
 *    - Public Directory.Documents/.soundgig_vault.dat
 *    - Android Auto-Backup (android:allowBackup="true")
 *    Documents directory survives package uninstallation on Android.
 *
 * 3. Web / PWA / Fallback:
 *    - IndexedDB ('soundgig_security_db')
 */

import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import {
  getLegacyBrandPrefix,
  getLegacyBrandTitle,
} from "../utils/storage-migration.js";

const VAULT_FILE_NAME = ".soundgig_vault.dat";
const IDB_DB_NAME = "soundgig_security_db";
const IDB_STORE_NAME = "security_vault";
const IDB_KEY = "trial_vault";

function getLegacyVaultFileName() {
  return `.${getLegacyBrandPrefix()}_vault.dat`;
}

function getLegacyIdbName() {
  return `${getLegacyBrandPrefix()}_security_db`;
}

export const isNativeAndroid = () =>
  typeof window !== "undefined" && !!window.Capacitor?.isNativePlatform?.();

export const isTauriDesktop = () =>
  typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;

/**
 * Lightweight IndexedDB persistence fallback
 */
function openSecurityDB(dbName = IDB_DB_NAME) {
  if (typeof window === "undefined" || !window.indexedDB) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(dbName, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME);
        }
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadFromIndexedDB(dbName = IDB_DB_NAME) {
  try {
    const db = await openSecurityDB(dbName);
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, "readonly");
        const store = tx.objectStore(IDB_STORE_NAME);
        const req = store.get(IDB_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

async function saveToIndexedDB(val, dbName = IDB_DB_NAME) {
  try {
    const db = await openSecurityDB(dbName);
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE_NAME, "readwrite");
        const store = tx.objectStore(IDB_STORE_NAME);
        const req = store.put(val, IDB_KEY);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    // Non-fatal
  }
}

async function readAndroidVaultPath(path) {
  try {
    const res = await Filesystem.readFile({
      path,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
    });
    if (res && res.data && typeof res.data === "string" && res.data.trim()) {
      return res.data.trim();
    }
  } catch {
    // Not found or inaccessible
  }
  return null;
}

/**
 * Loads the raw trial payload from the persistent platform anchor,
 * migrating seamlessly from legacy vault locations if present.
 */
export async function loadPersistentTrialVault() {
  // 1. Desktop (Tauri) — routed through allow-listed rustBridge._invoke (S-1)
  if (isTauriDesktop()) {
    try {
      const res = await rustBridge._invoke("load_persistent_trial_vault");
      if (res && typeof res === "string" && res.trim().length > 0) {
        return res.trim();
      }
    } catch (e) {
      console.warn("[PersistentVault] Tauri read error:", e);
    }
  }

  // 2. Android (Capacitor Filesystem in Documents)
  if (isNativeAndroid()) {
    const legacyFile = getLegacyVaultFileName();
    const legacyDir = getLegacyBrandTitle();
    const primaryPaths = [VAULT_FILE_NAME, `SoundGig/${VAULT_FILE_NAME}`];
    for (const p of primaryPaths) {
      const found = await readAndroidVaultPath(p);
      if (found) return found;
    }
    const legacyPaths = [legacyFile, `${legacyDir}/${legacyFile}`];
    for (const p of legacyPaths) {
      const found = await readAndroidVaultPath(p);
      if (found) {
        // Migrate into SoundGig vault path in background
        savePersistentTrialVault(found).catch(() => {});
        return found;
      }
    }
  }

  // 3. IndexedDB fallback (with one-time read fallback from legacy DB)
  const idbVal = await loadFromIndexedDB(IDB_DB_NAME);
  if (idbVal && typeof idbVal === "string") {
    return idbVal.trim();
  }
  const legacyIdbVal = await loadFromIndexedDB(getLegacyIdbName());
  if (legacyIdbVal && typeof legacyIdbVal === "string") {
    const trimmed = legacyIdbVal.trim();
    if (trimmed) {
      await saveToIndexedDB(trimmed, IDB_DB_NAME);
      return trimmed;
    }
  }

  return null;
}

/**
 * Saves the raw trial payload into persistent platform anchors
 */
export async function savePersistentTrialVault(payload) {
  if (!payload || typeof payload !== "string") return;

  // 1. Desktop (Tauri) — routed through allow-listed rustBridge._invoke (S-1)
  if (isTauriDesktop()) {
    try {
      await rustBridge._invoke("save_persistent_trial_vault", {
        payload,
      });
    } catch (e) {
      console.warn("[PersistentVault] Tauri write error:", e);
    }
  }

  // 2. Android (Capacitor Filesystem in Documents)
  if (isNativeAndroid()) {
    try {
      await Filesystem.writeFile({
        path: VAULT_FILE_NAME,
        directory: Directory.Documents,
        data: payload,
        encoding: Encoding.UTF8,
        recursive: true,
      });
    } catch (e) {
      console.warn("[PersistentVault] Android write to Documents root failed, trying subfolder:", e);
      try {
        await Filesystem.writeFile({
          path: `SoundGig/${VAULT_FILE_NAME}`,
          directory: Directory.Documents,
          data: payload,
          encoding: Encoding.UTF8,
          recursive: true,
        });
      } catch (subErr) {
        console.warn("[PersistentVault] Android write failed:", subErr);
      }
    }
  }

  // 3. IndexedDB fallback
  await saveToIndexedDB(payload, IDB_DB_NAME);
}
