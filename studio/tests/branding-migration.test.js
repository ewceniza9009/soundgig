import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getLegacyBrandPrefix,
  migrateLegacyStorage,
  installLegacyEventBridge,
} from "../src/utils/storage-migration.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const studioRoot = path.resolve(__dirname, "..");

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
  };
}

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "target" || entry.name === "build" || entry.name === ".gradle") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (entry.isFile() && exts.some((ext) => full.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("SoundGig Branding & Legacy Storage Migration (M-2)", () => {
  const legacyPrefix = getLegacyBrandPrefix();

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    delete globalThis.localStorage;
  });

  it("migrates legacy localStorage keys (pill pos, trial, license, settings, registrations) without data loss", () => {
    const store = createMemoryStorage({
      [`${legacyPrefix}_license_pill_pos`]: JSON.stringify({ top: 18, right: 64 }),
      [`${legacyPrefix}_master_volume_pct`]: "72",
      [`${legacyPrefix}_midikey_registrations`]: JSON.stringify({ A: { 1: { name: "Worship Grand" } } }),
      [`${legacyPrefix}_midikey_midi_mappings`]: JSON.stringify({ cc7: "masterVol" }),
      [`${legacyPrefix}_custom_extra_key`]: "keep-me",
      midikey_elite_license: JSON.stringify({ key: "PRO-TEST", activatedAt: 123456 }),
      midikey_elite_trial_state: JSON.stringify({ startedAt: 1700000000000 }),
    });

    const migrated = migrateLegacyStorage(store);
    expect(migrated).toBe(7);

    expect(store.getItem("soundgig_license_pill_pos")).toBe(JSON.stringify({ top: 18, right: 64 }));
    expect(store.getItem("soundgig_master_volume_pct")).toBe("72");
    expect(store.getItem("soundgig_registrations")).toContain("Worship Grand");
    expect(store.getItem("soundgig_midi_mappings")).toContain("masterVol");
    expect(store.getItem("soundgig_custom_extra_key")).toBe("keep-me");
    expect(store.getItem("soundgig_license")).toContain("PRO-TEST");
    expect(store.getItem("soundgig_trial_state")).toContain("1700000000000");

    // Legacy keys removed after migration
    expect(store.getItem(`${legacyPrefix}_license_pill_pos`)).toBeNull();
    expect(store.getItem("midikey_elite_license")).toBeNull();
    expect(store.getItem("midikey_elite_trial_state")).toBeNull();

    // Idempotent second run
    expect(migrateLegacyStorage(store)).toBe(0);
  });

  it("never overwrites already-existing soundgig_* keys during migration", () => {
    const store = createMemoryStorage({
      [`${legacyPrefix}_license_pill_pos`]: JSON.stringify({ top: 10, right: 10 }),
      soundgig_license_pill_pos: JSON.stringify({ top: 42, right: 99 }),
    });

    const migrated = migrateLegacyStorage(store);
    expect(migrated).toBe(0);
    expect(store.getItem("soundgig_license_pill_pos")).toBe(JSON.stringify({ top: 42, right: 99 }));
    expect(store.getItem(`${legacyPrefix}_license_pill_pos`)).toBeNull();
  });

  it("bridges legacy custom events to soundgig-* counterparts", () => {
    const target = new EventTarget();
    const received = [];
    target.addEventListener("soundgig-access-changed", (e) => received.push(["access", e.detail]));
    target.addEventListener("soundgig:panic", () => received.push(["panic", null]));

    installLegacyEventBridge(target);
    target.dispatchEvent(new CustomEvent(`${legacyPrefix}-access-changed`, { detail: { isLicensed: true } }));
    target.dispatchEvent(new CustomEvent(`${legacyPrefix}:panic`));

    expect(received).toEqual([
      ["access", { isLicensed: true }],
      ["panic", null],
    ]);
  });

  it("preserves migrated trial/license state when LicenseManager initializes", async () => {
    const store = createMemoryStorage({
      midikey_elite_trial_state: JSON.stringify({
        startedAt: Date.now() - 86400000,
        expiresAt: Date.now() + 29 * 86400000,
        lastSeenAt: Date.now(),
      }),
    });
    globalThis.localStorage = store;

    const { LicenseManager } = await import("../src/security/license-manager.js");
    const mgr = new LicenseManager();
    expect(mgr.storageKey).toBe("soundgig_license");
    expect(mgr.trialStorageKey).toBe("soundgig_trial_state");
    expect(store.getItem("soundgig_trial_state")).toBeTruthy();
    expect(store.getItem("midikey_elite_trial_state")).toBeNull();
  });

  it("contains no legacy brand identifier in studio/src, crates, or android sources", () => {
    const legacyRegex = new RegExp(legacyPrefix, "i");
    const dirs = [
      { dir: path.join(studioRoot, "src"), exts: [".js", ".css", ".html"] },
      { dir: path.join(repoRoot, "crates"), exts: [".rs", ".toml", ".json"] },
      { dir: path.join(repoRoot, "android", "app", "src"), exts: [".kt", ".java", ".cpp", ".h", ".xml"] },
    ];

    const hits = [];
    for (const { dir, exts } of dirs) {
      for (const file of walkFiles(dir, exts)) {
        const text = fs.readFileSync(file, "utf8");
        if (legacyRegex.test(text)) {
          hits.push(path.relative(repoRoot, file).replace(/\\/g, "/"));
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
