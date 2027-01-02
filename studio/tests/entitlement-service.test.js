import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("../src/audio/rust-native-bridge.js", () => ({
  rustBridge: { _invoke: native.invoke },
}));

describe("Security: entitlement-service.js & persistent-trial-vault.js", () => {
  beforeEach(() => {
    vi.resetModules();
    native.invoke.mockReset();
  });

  afterEach(() => {
    delete globalThis.window;
  });

  it("resolves canonical feature IDs, legacy aliases, and rejects unknown values", async () => {
    const { FEATURE_IDS, resolveFeatureId, freeStatus } = await import(
      "../src/security/entitlement-service.js"
    );

    for (const id of FEATURE_IDS) {
      expect(resolveFeatureId(id)).toBe(id);
    }
    expect(resolveFeatureId("Master WAV Audio Recording")).toBe("WavRecorder");
    expect(resolveFeatureId("4-Timbre Layered Combi Presets")).toBe("Combi4Timbre");
    expect(resolveFeatureId("Split Keyboard Zones")).toBe("SplitZones");
    expect(resolveFeatureId("Backing Track Player")).toBe("MediaPlayer");
    expect(resolveFeatureId("Custom Bank Import")).toBe("CustomBankImport");
    expect(resolveFeatureId("Live Setlist & Song Notes")).toBe("RigPersistence");

    expect(resolveFeatureId(null)).toBeNull();
    expect(resolveFeatureId("")).toBeNull();
    expect(resolveFeatureId("NotARealFeature")).toBeNull();

    const free = freeStatus("clock_rollback");
    expect(free.isLicensed).toBe(false);
    expect(free.canPlayFull).toBe(false);
    expect(free.features).toEqual([]);
    expect(free.reason).toBe("clock_rollback");
  });

  it("normalizes null/malformed and valid native entitlement payloads and isolates throwing subscribers", async () => {
    const { EntitlementService } = await import(
      "../src/security/entitlement-service.js"
    );
    const service = new EntitlementService();

    const seen = [];
    const unsubscribe = service.subscribe((s) => seen.push(s.badgeText));
    service.subscribe(() => {
      throw new Error("broken subscriber");
    });

    // Null / invalid payload degrades safely to FREE
    native.invoke.mockResolvedValueOnce(null);
    const s1 = await service.refresh();
    expect(s1.isLicensed).toBe(false);
    expect(s1.badgeText).toBe("FREE");
    expect(s1.features).toEqual([]);

    // Valid payload using `type` fallback, filtering unknown features, and ignoring non-numeric metadata
    native.invoke.mockResolvedValueOnce({
      isLicensed: true,
      isTrial: true,
      isExpired: false,
      canPlayFull: true,
      badgeText: "TRIAL",
      badgeClass: "trial",
      type: "Trial License",
      licensee: "Stage Player",
      expires: "2027-02-01",
      daysRemaining: "15",
      features: ["Combi4Timbre", "UnknownFeat", "WavRecorder"],
      machineCode: "SG-1234",
      machineHash: "hash-abc",
      reason: "ok",
      lastSeenUnix: 1800000000,
      trialStartedUnix: "bad-ts",
    });

    const s2 = await service.refresh();
    expect(s2.type).toBe("Trial License");
    expect(s2.licensee).toBe("Stage Player");
    expect(s2.daysRemaining).toBeNull();
    expect(s2.lastSeenUnix).toBe(1800000000);
    expect(s2.trialStartedUnix).toBeNull();
    expect(s2.features).toEqual(["Combi4Timbre", "WavRecorder"]);
    expect(s2.reason).toBe("ok");

    // has() checks
    expect(service.has()).toBe(true);
    expect(service.has("")).toBe(true);
    expect(service.has("Wav Recording")).toBe(true);
    expect(service.has("MediaPlayer")).toBe(false);
    expect(service.has("NotAFeature")).toBe(false);
    expect(service.getStatus()).toBe(s2);

    // Unsubscribe stops further notifications
    unsubscribe();
    expect(seen).toEqual(["FREE", "TRIAL"]);

    native.invoke.mockResolvedValueOnce("non-object");
    await service.refresh();
    expect(seen).toEqual(["FREE", "TRIAL"]);
  });

  it("handles getMachineCode fallback, importCode, importFile, and clear", async () => {
    const { EntitlementService } = await import(
      "../src/security/entitlement-service.js"
    );
    const service = new EntitlementService();

    native.invoke.mockResolvedValueOnce("SG-LIVE-CODE");
    expect(await service.getMachineCode()).toBe("SG-LIVE-CODE");

    native.invoke.mockResolvedValueOnce("");
    expect(await service.getMachineCode()).toBe("NATIVE UNAVAILABLE");

    native.invoke.mockImplementation(async (cmd, payload) => {
      if (cmd === "import_license_code") return { success: true, code: payload.code };
      if (cmd === "import_license_file") return { success: true, path: payload.path };
      if (cmd === "clear_license") return { success: true };
      if (cmd === "get_entitlement") return { isLicensed: false, features: [] };
      return null;
    });

    expect(await service.importCode("sg-code")).toEqual({ success: true, code: "sg-code" });
    expect(await service.importFile("C:/tmp/test.sglic")).toEqual({
      success: true,
      path: "C:/tmp/test.sglic",
    });
    await service.clear();

    const calledCmds = native.invoke.mock.calls.map(([cmd]) => cmd);
    expect(calledCmds).toContain("import_license_code");
    expect(calledCmds).toContain("import_license_file");
    expect(calledCmds).toContain("clear_license");
    expect(calledCmds.filter((c) => c === "get_entitlement").length).toBe(3);
  });

  it("exercises persistent-trial-vault platform helpers and read-only native vault adapter", async () => {
    globalThis.window = { __SOUNDGIG_ANDROID__: {}, __TAURI_INTERNALS__: {} };
    const vault = await import("../src/security/persistent-trial-vault.js");

    expect(vault.isNativeAndroid()).toBe(true);
    expect(vault.isTauriDesktop()).toBe(true);

    native.invoke.mockResolvedValueOnce(null);
    expect(await vault.loadPersistentTrialVault()).toBeNull();

    native.invoke.mockResolvedValueOnce({
      trialStartedUnix: 1700000000,
      lastSeenUnix: 1700003600,
    });
    const raw = await vault.loadPersistentTrialVault();
    expect(JSON.parse(raw)).toEqual({
      version: 1,
      trialStartedUnix: 1700000000,
      lastSeenUnix: 1700003600,
      source: "native-vault",
    });

    expect(await vault.savePersistentTrialVault("{}")).toBe(true);

    globalThis.window = {};
    expect(vault.isNativeAndroid()).toBe(false);
    expect(vault.isTauriDesktop()).toBe(false);
  });
});
