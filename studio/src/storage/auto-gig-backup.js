// @ts-check
/**
 * Automatic local gig recovery snapshot.
 * Saves a full portable gig bundle plus the current working session.
 */

import {
  exportFullGigBackup,
  importFullGigBackup,
} from "./full-gig-backup.js";
import { recordSessionEvent } from "./session-timeline.js";

export const AUTO_GIG_BACKUP_KEY = "soundgig_auto_gig_backup_v1";
export const AUTO_GIG_BACKUP_DATE_KEY = "soundgig_auto_gig_backup_date";
export const AUTO_GIG_BACKUP_SCHEMA = "soundgig-auto-gig-backup-v2";

function checksum(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function serializePayload(payload) {
  const contents = JSON.stringify(payload);
  return JSON.stringify({ ...payload, checksum: checksum(contents) });
}

function parsePayload(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Backup data is malformed." };
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.backup !== "object") {
    return { ok: false, error: "Backup structure is invalid." };
  }
  if (parsed.schema === AUTO_GIG_BACKUP_SCHEMA) {
    const { checksum: actual, ...payload } = parsed;
    if (typeof actual !== "string" || checksum(JSON.stringify(payload)) !== actual) {
      return { ok: false, error: "Backup integrity check failed." };
    }
  } else if (parsed.schema !== undefined) {
    return { ok: false, error: "Backup version is not supported." };
  }
  if (typeof parsed.backup.schema !== "string" || !parsed.backup.data || typeof parsed.backup.data !== "object") {
    return { ok: false, error: "Gig backup contents are invalid." };
  }
  if (parsed.session !== null && parsed.session !== undefined && typeof parsed.session !== "string") {
    return { ok: false, error: "Session snapshot is invalid." };
  }
  return { ok: true, value: parsed, migrated: parsed.schema !== AUTO_GIG_BACKUP_SCHEMA };
}

export function captureAutoGigBackup() {
  let session = null;
  try {
    session = localStorage.getItem("soundgig_session_v1");
  } catch {}
  return {
    schema: AUTO_GIG_BACKUP_SCHEMA,
    timestamp: new Date().toISOString(),
    session,
    backup: exportFullGigBackup(),
  };
}

export function saveAutoGigBackup(force = false) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    if (!force && localStorage.getItem(AUTO_GIG_BACKUP_DATE_KEY) === today) {
      return false;
    }
  } catch {
    // A failed date read must not prevent a best-effort snapshot write.
  }
  const payload = captureAutoGigBackup();
  const serialized = serializePayload(payload);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      localStorage.setItem(AUTO_GIG_BACKUP_KEY, serialized);
      localStorage.setItem(AUTO_GIG_BACKUP_DATE_KEY, today);
      recordSessionEvent("backup", "Automatic gig snapshot saved", { attempt: attempt + 1 });
      return true;
    } catch {
      // Retry transient quota/storage failures. The write remains bounded and local.
    }
  }
  recordSessionEvent("backup", "Automatic gig snapshot failed after retries", { attempts: 3 });
  return false;
}

export function saveAutoGigBackupBeforeRiskyChange() {
  return saveAutoGigBackup(true);
}

export function maybeAutoGigBackup() {
  return saveAutoGigBackup(false);
}

export function hasAutoGigBackup() {
  return getAutoGigBackupInfo()?.status === "ready";
}

export function getAutoGigBackupInfo() {
  try {
    const raw = localStorage.getItem(AUTO_GIG_BACKUP_KEY);
    if (!raw) return null;
    const result = parsePayload(raw);
    if (!result.ok) return { timestamp: null, keyCount: 0, status: "invalid", error: result.error };
    const parsed = result.value;
    return {
      timestamp: typeof parsed.timestamp === "string" ? parsed.timestamp : null,
      keyCount: Number(parsed.backup?.keyCount) || 0,
      status: "ready",
      migrated: result.migrated,
    };
  } catch {
    return null;
  }
}

export function restoreAutoGigBackup() {
  try {
    const raw = localStorage.getItem(AUTO_GIG_BACKUP_KEY);
    if (!raw) return false;
    const validation = parsePayload(raw);
    if (!validation.ok) return false;
    const parsed = validation.value;
    const restored = importFullGigBackup(parsed.backup);
    if (!restored.ok) return false;
    if (parsed.session) {
      localStorage.setItem("soundgig_session_v1", parsed.session);
    } else {
      localStorage.removeItem("soundgig_session_v1");
    }
    recordSessionEvent("restore", "Automatic gig snapshot restored", { timestamp: parsed.timestamp || null });
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}
