import { describe, expect, it } from "vitest";
import { isValidBanksShape } from "../src/security/setlist-validation.js";
import {
  applyRigBackupExtras,
  buildRigBackupPayload,
  MAX_RIG_BACKUP_BYTES,
  parseRigBackupPayload,
  RIG_BACKUP_EXTRA_KEYS,
  RIG_BACKUP_FORMAT,
  RIG_BACKUP_VERSION,
} from "../src/storage/rig-backup.js";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function sampleBanks() {
  return {
    A: [
      {
        slot: 1,
        name: "Grand Worship",
        type: "combi",
        activeCombiId: "worship_grand_pad",
      },
    ],
    B: [],
    C: [],
    D: [],
  };
}

describe("Portable Rig Backup v2 (Windows <-> Android sync)", () => {
  it("exports allow-listed user sections and ignores private/license keys", () => {
    const storage = createMemoryStorage({
      [RIG_BACKUP_EXTRA_KEYS.fxMemory]: '{"version":2,"patches":{}}',
      [RIG_BACKUP_EXTRA_KEYS.midiMappings]: '{"master_vol":{"cc":7}}',
      [RIG_BACKUP_EXTRA_KEYS.setlist]: '[{"name":"Opening"}]',
      soundgig_license_vault: "SECRET_DO_NOT_EXPORT",
    });

    const payload = buildRigBackupPayload(sampleBanks(), storage);
    expect(payload.format).toBe(RIG_BACKUP_FORMAT);
    expect(payload.version).toBe(RIG_BACKUP_VERSION);
    expect(payload.banks).toEqual(sampleBanks());
    expect(payload.extras.fxMemory).toBe('{"version":2,"patches":{}}');
    expect(payload.extras.midiMappings).toBe('{"master_vol":{"cc":7}}');
    expect(payload.extras.setlist).toBe('[{"name":"Opening"}]');
    expect(JSON.stringify(payload)).not.toContain("SECRET_DO_NOT_EXPORT");
  });

  it("round-trips v2 backup bundles and strips unknown extra keys on import", () => {
    const sourceStorage = createMemoryStorage({
      [RIG_BACKUP_EXTRA_KEYS.userPresets]: '[{"id":"p1"}]',
      [RIG_BACKUP_EXTRA_KEYS.chordActiveBank]: "neo_soul",
    });
    const payload = buildRigBackupPayload(sampleBanks(), sourceStorage);
    // Inject an unauthorized key to prove allow-list enforcement
    payload.extras.maliciousKey = "hacked";

    const parsed = parseRigBackupPayload(JSON.stringify(payload), isValidBanksShape);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.version).toBe(2);
    expect(parsed.extras.userPresets).toBe('[{"id":"p1"}]');
    expect(parsed.extras.chordActiveBank).toBe("neo_soul");
    expect("maliciousKey" in parsed.extras).toBe(false);

    const targetStorage = createMemoryStorage();
    const count = applyRigBackupExtras(parsed.extras, targetStorage);
    expect(count).toBe(2);
    expect(targetStorage.getItem(RIG_BACKUP_EXTRA_KEYS.userPresets)).toBe('[{"id":"p1"}]');
    expect(targetStorage.getItem(RIG_BACKUP_EXTRA_KEYS.chordActiveBank)).toBe("neo_soul");
  });

  it("remains backwards-compatible with legacy v1 banks-only .mkgig files", () => {
    const legacy = JSON.stringify(sampleBanks());
    const parsed = parseRigBackupPayload(legacy, isValidBanksShape);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.version).toBe(1);
    expect(parsed.banks).toEqual(sampleBanks());
    expect(parsed.extras).toEqual({});
  });

  it("rejects empty, oversized, malformed, and invalid-shape payloads", () => {
    expect(parseRigBackupPayload("", isValidBanksShape).ok).toBe(false);
    expect(parseRigBackupPayload("{bad json", isValidBanksShape).ok).toBe(false);
    expect(parseRigBackupPayload("[]", isValidBanksShape).ok).toBe(false);
    expect(
      parseRigBackupPayload("x".repeat(MAX_RIG_BACKUP_BYTES + 1), isValidBanksShape).ok,
    ).toBe(false);
  });
});
