import { describe, it, expect, beforeEach } from "vitest";
import {
  COMBI_TIMBRES,
  HD_SOUNDBANKS,
  getUserBanks,
  registerUserBank,
  unregisterUserBank,
} from "../src/audio/multi-layer-engine.js";
import { ALLOWED_NATIVE_COMMANDS } from "../src/audio/rust-native-bridge.js";

describe("Phase 1 — User SoundFont (.sf2) & WAV Import", () => {
  beforeEach(() => {
    for (const b of getUserBanks()) {
      unregisterUserBank(b.id);
    }
  });

  it("allow-lists all four user sound import bridge commands", () => {
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_list_user_banks")).toBe(true);
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_pick_user_sound")).toBe(true);
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_import_user_sound")).toBe(true);
    expect(ALLOWED_NATIVE_COMMANDS.has("sg_delete_user_bank")).toBe(true);
  });

  it("registers and unregisters user_* banks across HD_SOUNDBANKS and COMBI_TIMBRES", () => {
    const baseCount = COMBI_TIMBRES.length;
    const entry = registerUserBank({ id: "user_warm_brass", name: "Warm Brass" });
    expect(entry).toEqual({
      id: "user_warm_brass",
      name: "Warm Brass",
      category: "User Imported",
    });
    expect(HD_SOUNDBANKS.user_warm_brass?.name).toBe("Warm Brass");
    expect(COMBI_TIMBRES.length).toBe(baseCount + 1);
    expect(COMBI_TIMBRES[0].value).toBe("user_warm_brass");
    expect(COMBI_TIMBRES[0].bank).toBe("USER");
    expect(getUserBanks()).toHaveLength(1);

    // Rejects non-user_ IDs so bundled banks cannot be shadowed or deleted
    expect(registerUserBank({ id: "acoustic_grand_piano", name: "Spoof" })).toBeNull();
    expect(unregisterUserBank("acoustic_grand_piano")).toBe(false);

    // Unregister cleanly restores catalog
    expect(unregisterUserBank("user_warm_brass")).toBe(true);
    expect(HD_SOUNDBANKS.user_warm_brass).toBeUndefined();
    expect(COMBI_TIMBRES.length).toBe(baseCount);
    expect(getUserBanks()).toHaveLength(0);
  });
});
