import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("../src/audio/rust-native-bridge.js", () => ({
  rustBridge: { _invoke: native.invoke },
}));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function installDom() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  globalThis.window = {
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

describe("Track B licensing: native authority only", () => {
  beforeEach(() => {
    vi.resetModules();
    native.invoke.mockReset();
    native.invoke.mockImplementation(() => ({}));
    installDom();
  });

  afterEach(() => {
    delete globalThis.window;
    delete globalThis.localStorage;
    delete globalThis.CustomEvent;
  });

  it("rejects legacy activation formats without invoking native verification", async () => {
    const { LicenseManager } = await import("../src/security/license-manager.js");
    const manager = new LicenseManager();
    native.invoke.mockClear();

    const legacy = await manager.importLicenseCode("MKPRO-1234-ABCD");
    expect(legacy.success).toBe(false);
    expect(legacy.error).toMatch(/Legacy key formats are no longer accepted/);
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it("surfaces the native rejection reason from import_license_code", async () => {
    native.invoke.mockImplementation((command, payload) => {
      if (command === "import_license_code") {
        expect(payload.code).toBe("bad-code");
        return { success: false, error: "license is for another machine" };
      }
      if (command === "get_entitlement") return { isLicensed: false, features: [] };
      return {};
    });
    const { LicenseManager } = await import("../src/security/license-manager.js");
    const manager = new LicenseManager();
    native.invoke.mockClear();

    const result = await manager.importLicenseCode("bad-code");
    expect(result.success).toBe(false);
    expect(result.error).toBe("license is for another machine");
  });

  it("projects native camelCase status and filters unknown feature ids", async () => {
    native.invoke.mockImplementation((command) => {
      if (command !== "get_entitlement") return {};
      return {
        isLicensed: true,
        isTrial: false,
        isExpired: false,
        canPlayFull: true,
        badgeText: "★ PRO",
        badgeClass: "pro",
        licenseType: "Provider-issued license",
        features: ["Combi4Timbre", "WavRecorder", "NotAFeature"],
        machineCode: "SG-AABBCCDD-11223344-55667788-99AABBCC",
        lastSeenUnix: 1_800_000_000,
      };
    });

    const { LicenseManager } = await import("../src/security/license-manager.js");
    const manager = new LicenseManager();

    expect(manager.isLicensed()).toBe(true);
    expect(manager.getLicenseInfo().features).toEqual(["Combi4Timbre", "WavRecorder"]);
    expect(manager.hasFeature("WavRecorder")).toBe(true);
    expect(manager.hasFeature("MediaPlayer")).toBe(false);
    expect(manager.hasFeature("NotAFeature")).toBe(false);
    expect(manager.hasProAccess("NotAFeature")).toBe(false);
    expect(manager.hasProAccess()).toBe(true);
    expect(manager.getLicenseInfo().machineCode).toBe("SG-AABBCCDD-11223344-55667788-99AABBCC");
    expect(native.invoke.mock.calls.some(([command]) => command === "import_license_code")).toBe(
      false,
    );
  });

  it("never grants Pro from window.__SOUNDGIG_NATIVE__ or localStorage", async () => {
    window.__SOUNDGIG_NATIVE__ = {
      isPro: () => true,
      hasFeature: () => true,
    };
    localStorage.setItem(
      "soundgig_license",
      JSON.stringify({ isLicensed: true, signature: "forged" }),
    );
    native.invoke.mockImplementation((command) =>
      command === "get_entitlement"
        ? {
            isLicensed: false,
            isTrial: false,
            isExpired: true,
            canPlayFull: false,
            features: [],
          }
        : {},
    );

    const { LicenseManager } = await import("../src/security/license-manager.js");
    const manager = new LicenseManager();

    expect(manager.hasProAccess()).toBe(false);
    expect(manager.hasFeature("WavRecorder")).toBe(false);
    expect(manager.requirePro("Wav Recording", "WavRecorder")).toBe(false);
  });

  it("routes import and clear through native commands only", async () => {
    native.invoke.mockImplementation((command, payload) => {
      if (command === "get_entitlement") return { isLicensed: false, features: [] };
      if (command === "import_license_code") {
        expect(payload.code).toBe("eyJzY2hlbWEiOiJzZ2xpYy12MSJ9");
        return { licenseId: "sglic-test" };
      }
      if (command === "import_license_file") {
        expect(payload.path).toBe("C:\\licenses\\test.sglic");
        return { licenseId: "sglic-file" };
      }
      if (command === "clear_license") return null;
      return {};
    });

    const { LicenseManager } = await import("../src/security/license-manager.js");
    const manager = new LicenseManager();
    native.invoke.mockClear();

    expect((await manager.importLicenseCode("eyJzY2hlbWEiOiJzZ2xpYy12MSJ9")).success).toBe(true);
    expect((await manager.importLicenseFile("C:\\licenses\\test.sglic")).success).toBe(true);
    await manager.deactivate();

    expect(native.invoke.mock.calls.map(([command]) => command)).toEqual([
      "import_license_code",
      "get_entitlement",
      "import_license_file",
      "get_entitlement",
      "clear_license",
      "get_entitlement",
    ]);
  });
});

describe("Track B licensing source hygiene", () => {
  it("contains no browser signature authority, salts, or native Pro bypass", () => {
    const files = [
      "src/security/license-manager.js",
      "src/security/entitlement-service.js",
      "src/security/persistent-trial-vault.js",
      "src/components/license-modal.js",
    ];

    for (const rel of files) {
      const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(source, `${rel} must not use browser Web Crypto`).not.toMatch(
        /crypto\.subtle|import\s+.*crypto/i,
      );
      expect(source, `${rel} must not contain legacy salts`).not.toMatch(
        /TRIAL_SALT|ACTIVATION_HMAC_SALT/,
      );
      expect(source, `${rel} must not trust the audio native bridge for Pro`).not.toMatch(
        /window\.__SOUNDGIG_NATIVE__/,
      );
    }

    const bridge = fs.readFileSync(path.join(ROOT, "src/audio/rust-native-bridge.js"), "utf8");
    expect(bridge, "audio bridge must not read Pro state from the native flag").not.toMatch(
      /__SOUNDGIG_NATIVE__\??\.(isPro|hasFeature|isLicensed)/,
    );
    for (const command of [
      "get_machine_code",
      "get_entitlement",
      "has_feature",
      "import_license_code",
      "import_license_file",
      "clear_license",
    ]) {
      expect(bridge, `native bridge must allow ${command}`).toContain(`"${command}"`);
    }
  });
});
