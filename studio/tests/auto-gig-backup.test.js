import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_GIG_BACKUP_KEY,
  getAutoGigBackupInfo,
  maybeAutoGigBackup,
  saveAutoGigBackup,
} from "../src/storage/auto-gig-backup.js";

describe("automatic gig backup integrity and storage handling", () => {
  let values;

  beforeEach(() => {
    values = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key),
    });
  });

  it("stores a versioned, integrity-checked snapshot and reports its status", () => {
    expect(saveAutoGigBackup(true)).toBe(true);
    expect(getAutoGigBackupInfo()).toMatchObject({ status: "ready", keyCount: 0 });
    const stored = JSON.parse(values.get(AUTO_GIG_BACKUP_KEY));
    stored.session = "tampered";
    values.set(AUTO_GIG_BACKUP_KEY, JSON.stringify(stored));
    expect(getAutoGigBackupInfo()).toMatchObject({ status: "invalid" });
  });

  it("keeps the daily backup gate and retries failed writes", () => {
    expect(saveAutoGigBackup(true)).toBe(true);
    expect(maybeAutoGigBackup()).toBe(false);

    let writes = 0;
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        writes += 1;
        if (writes < 3) throw new Error("temporary storage failure");
      },
      removeItem: () => {},
    });
    expect(saveAutoGigBackup(true)).toBe(true);
    expect(writes).toBe(5);
  });
});
