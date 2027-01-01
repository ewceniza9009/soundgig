// @ts-check
/**
 * Automatic local gig recovery snapshot.
 * Saves a full portable gig bundle plus the current working session.
 */

import {
  exportFullGigBackup,
  importFullGigBackup,
} from "./full-gig-backup.js";

export const AUTO_GIG_BACKUP_KEY = "soundgig_auto_gig_backup_v1";
export const AUTO_GIG_BACKUP_DATE_KEY = "soundgig_auto_gig_backup_date";

function capture() {
  let session = null;
  try {
    session = localStorage.getItem("soundgig_session_v1");
  } catch {}
  return {
    timestamp: new Date().toISOString(),
    session,
    backup: exportFullGigBackup(),
  };
}

export function saveAutoGigBackup(force = false) {
  try {
    const today = new Date().toISOString().slice(0, 10);
    if (!force && localStorage.getItem(AUTO_GIG_BACKUP_DATE_KEY) === today) {
      return false;
    }
    localStorage.setItem(AUTO_GIG_BACKUP_KEY, JSON.stringify(capture()));
    localStorage.setItem(AUTO_GIG_BACKUP_DATE_KEY, today);
    return true;
  } catch {
    return false;
  }
}

export function saveAutoGigBackupBeforeRiskyChange() {
  return saveAutoGigBackup(true);
}

export function maybeAutoGigBackup() {
  return saveAutoGigBackup(false);
}

export function hasAutoGigBackup() {
  try {
    return Boolean(localStorage.getItem(AUTO_GIG_BACKUP_KEY));
  } catch {
    return false;
  }
}

export function getAutoGigBackupInfo() {
  try {
    const raw = localStorage.getItem(AUTO_GIG_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return {
      timestamp: typeof parsed.timestamp === "string" ? parsed.timestamp : null,
      keyCount: Number(parsed.backup?.keyCount) || 0,
    };
  } catch {
    return null;
  }
}

export function restoreAutoGigBackup() {
  try {
    const raw = localStorage.getItem(AUTO_GIG_BACKUP_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const result = importFullGigBackup(parsed.backup);
    if (!result.ok) return false;
    if (parsed.session) {
      localStorage.setItem("soundgig_session_v1", parsed.session);
    } else {
      localStorage.removeItem("soundgig_session_v1");
    }
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}
