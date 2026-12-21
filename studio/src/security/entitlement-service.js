// @ts-check
/**
 * Frontend projection of the native entitlement authority.
 *
 * The browser never verifies signatures and never decides Pro access. It only
 * caches the status returned by `get_entitlement` and asks native code to import
 * or clear a signed .sglic document.
 */

import { rustBridge } from "../audio/rust-native-bridge.js";

export const FEATURE_IDS = Object.freeze([
  "Combi4Timbre",
  "SplitZones",
  "RigPersistence",
  "WavRecorder",
  "MediaPlayer",
  "CustomBankImport",
]);

const FEATURE_ALIASES = Object.freeze({
  "Master WAV Audio Recording": "WavRecorder",
  "Wav Recording": "WavRecorder",
  "Storing Custom Stage Rigs": "RigPersistence",
  "Saving Custom Stage Rigs": "RigPersistence",
  "Exporting Stage Rigs & Setlist": "RigPersistence",
  "Importing Stage Rigs & Setlist": "RigPersistence",
  "Setlist & Custom Patches": "RigPersistence",
  "Live Setlist & Song Notes": "RigPersistence",
  "4-Timbre Layered Combi Presets": "Combi4Timbre",
  "Split Keyboard Zones": "SplitZones",
  "Backing Track Player": "MediaPlayer",
  "Media Player": "MediaPlayer",
  "Custom Bank Import": "CustomBankImport",
});

export function resolveFeatureId(value) {
  if (!value) return null;
  if (FEATURE_IDS.includes(value)) return value;
  if (FEATURE_ALIASES[value]) return FEATURE_ALIASES[value];
  return null;
}

export function freeStatus(reason = null) {
  return {
    isLicensed: false,
    isTrial: false,
    isExpired: true,
    canPlayFull: false,
    badgeText: "FREE",
    badgeClass: "expired",
    type: "SoundGig Free",
    licensee: "Free Mode",
    expires: "Unlimited",
    daysRemaining: null,
    features: [],
    machineCode: "NATIVE UNAVAILABLE",
    machineHash: "",
    reason,
    lastSeenUnix: null,
    trialStartedUnix: null,
  };
}

function normalizeStatus(raw) {
  if (!raw || typeof raw !== "object") return freeStatus();
  return {
    isLicensed: !!raw.isLicensed,
    isTrial: !!raw.isTrial,
    isExpired: !!raw.isExpired,
    canPlayFull: !!raw.canPlayFull,
    badgeText: String(raw.badgeText || "FREE"),
    badgeClass: String(raw.badgeClass || "expired"),
    type: String(raw.licenseType || raw.type || "SoundGig Free"),
    licensee: String(raw.licensee || "Free Mode"),
    expires: String(raw.expires || "Unlimited"),
    daysRemaining:
      typeof raw.daysRemaining === "number" ? raw.daysRemaining : null,
    features: Array.isArray(raw.features)
      ? raw.features.filter((feature) => FEATURE_IDS.includes(feature))
      : [],
    machineCode: String(raw.machineCode || "SG-UNAVAILABLE"),
    machineHash: String(raw.machineHash || ""),
    reason: raw.reason ? String(raw.reason) : null,
    lastSeenUnix:
      typeof raw.lastSeenUnix === "number" ? raw.lastSeenUnix : null,
    trialStartedUnix:
      typeof raw.trialStartedUnix === "number" ? raw.trialStartedUnix : null,
  };
}

export class EntitlementService {
  constructor() {
    this.status = freeStatus();
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify() {
    for (const listener of this.listeners) {
      try {
        listener(this.status);
      } catch {
        // A broken consumer must never block entitlement propagation.
      }
    }
  }

  async refresh() {
    const raw = await rustBridge._invoke("get_entitlement");
    this.status = normalizeStatus(raw);
    this.notify();
    return this.status;
  }

  getStatus() {
    return this.status;
  }

  has(feature) {
    if (feature == null || feature === "") return this.status.canPlayFull;
    const id = resolveFeatureId(feature);
    if (!id) return false;
    return this.status.features.includes(id);
  }

  async getMachineCode() {
    const code = await rustBridge._invoke("get_machine_code");
    return typeof code === "string" && code ? code : this.status.machineCode;
  }

  async importCode(code) {
    const result = await rustBridge._invoke("import_license_code", { code });
    await this.refresh();
    return result;
  }

  async importFile(path) {
    const result = await rustBridge._invoke("import_license_file", { path });
    await this.refresh();
    return result;
  }

  async clear() {
    await rustBridge._invoke("clear_license");
    await this.refresh();
  }
}

export const entitlementService = new EntitlementService();
