// @ts-check
/**
 * SoundGig Studio license facade.
 *
 * Track B cutover: there is no browser-side signature authority. All Pro access
 * comes from the native entitlement service backed by Ed25519 `.sglic` documents
 * and an OS-protected vault. Legacy trial/license localStorage keys are migrated
 * for display compatibility only and can no longer grant access.
 */

import { migrateLegacyStorage } from "../utils/storage-migration.js";
import {
  entitlementService,
  resolveFeatureId,
} from "./entitlement-service.js";
import {
  loadPersistentTrialVault,
  savePersistentTrialVault,
} from "./persistent-trial-vault.js";

const TRIAL_MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

export class LicenseManager {
  constructor(_options = {}) {
    migrateLegacyStorage();
    this.storageKey = "soundgig_license";
    this.trialStorageKey = "soundgig_trial_state";
    this.licenseData = this.loadLicense();
    this.trialData = this.initOrLoadTrial();
    this._unsubscribe = entitlementService.subscribe(() => this.dispatchAccessChanged());
    this.revalidateLicense();
    this.syncPersistentTrial();
  }

  loadLicense() {
    if (typeof localStorage === "undefined") return null;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  initOrLoadTrial() {
    if (typeof localStorage === "undefined") {
      return { signature: "NATIVE", trialDaysTotal: 30 };
    }
    try {
      const raw = localStorage.getItem(this.trialStorageKey);
      if (!raw) return { signature: "NATIVE", trialDaysTotal: 30 };
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object"
        ? { ...parsed, signature: "NATIVE" }
        : { signature: "NATIVE", trialDaysTotal: 30 };
    } catch {
      return { signature: "NATIVE", trialDaysTotal: 30 };
    }
  }

  async syncPersistentTrial() {
    // Read-only mirror for diagnostics/compat; the native vault is authoritative.
    try {
      await loadPersistentTrialVault();
    } catch {
      // No-op: browser/preview builds simply remain Free.
    }
  }

  async savePersistentAnchor(_trial) {
    // Recording is owned by the native vault now.
    try {
      await savePersistentTrialVault("");
    } catch {
      // No-op.
    }
  }

  dispatchAccessChanged() {
    if (typeof window === "undefined") return;
    try {
      window.dispatchEvent(
        new CustomEvent("soundgig-access-changed", {
          detail: entitlementService.getStatus(),
        }),
      );
    } catch {
      // Non-DOM test environments do not need the event bridge.
    }
  }

  async revalidateLicense() {
    await entitlementService.refresh();
    return entitlementService.getStatus();
  }

  getAccessStatus() {
    return entitlementService.getStatus();
  }

  getLicenseInfo() {
    return entitlementService.getStatus();
  }

  isLicensed() {
    return entitlementService.getStatus().isLicensed;
  }

  hasFeature(featureId) {
    return entitlementService.has(featureId);
  }

  hasProAccess(feature = null) {
    if (feature == null || feature === "") return entitlementService.getStatus().canPlayFull;
    return entitlementService.has(feature);
  }

  requirePro(featureName = "This Pro Feature", featureId = null) {
    const id = featureId || resolveFeatureId(featureName);
    if (this.hasProAccess(id || featureName)) return true;
    if (typeof window !== "undefined") {
      try {
        window.dispatchEvent(
          new CustomEvent("soundgig-open-license-modal", {
            detail: {
              reason: `${featureName} is a Pro feature. Import a signed SoundGig license to unlock it.`,
            },
          }),
        );
      } catch {
        // No-op in non-DOM tests.
      }
    }
    return false;
  }

  async getMachineCode() {
    return entitlementService.getMachineCode();
  }

  async importLicenseCode(code) {
    const raw = String(code || "").trim();
    if (!raw) return { success: false, error: "Paste a .sglic document or activation code." };
    if (raw.startsWith("MKPRO-") || raw.startsWith("MKACT-")) {
      return {
        success: false,
        error: "Legacy key formats are no longer accepted. Import a signed .sglic license.",
      };
    }
    const result = await entitlementService.importCode(raw);
    if (!result || typeof result !== "object") {
      return { success: false, error: "SG-LIC-DIAG-4: native bridge returned no import result." };
    }
    if (result.success === false) {
      return {
        success: false,
        error: String(result.error || "SG-LIC-DIAG-4: native verifier returned no reason."),
      };
    }
    return { success: true, status: entitlementService.getStatus() };
  }

  async importLicenseFile(path) {
    const result = await entitlementService.importFile(String(path || ""));
    if (!result || typeof result !== "object") {
      return { success: false, error: "SG-LIC-DIAG-4: native bridge returned no file result." };
    }
    if (result.success === false) {
      return {
        success: false,
        error: String(result.error || "SG-LIC-DIAG-4: native verifier returned no file reason."),
      };
    }
    return { success: true, status: entitlementService.getStatus() };
  }

  /** Backward-compatible facade used by the activation form. */
  async activate(key, _activationCode = null) {
    return this.importLicenseCode(key);
  }

  async deactivate() {
    await entitlementService.clear();
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(this.storageKey);
      localStorage.removeItem(this.trialStorageKey);
    }
    this.licenseData = null;
    this.trialData = { signature: "NATIVE", trialDaysTotal: 30 };
    return entitlementService.getStatus();
  }

  async expireTrial() {
    // Trial expiry is decided by the native vault clock anchor; this is a UI-only hint.
    await entitlementService.refresh();
    return entitlementService.getStatus();
  }

  getTrialMaxDurationMs() {
    return TRIAL_MAX_DURATION_MS;
  }
}

export const licenseManager = new LicenseManager();
