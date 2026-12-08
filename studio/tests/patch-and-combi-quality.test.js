import { describe, expect, it } from "vitest";
import { TRITON_BANKS } from "../src/triton/triton-soundbanks.js";
import { resolveTritonProgram } from "../src/triton/combi-timbres.js";
import { COMBI_PRESETS, MultiLayerEngine } from "../src/audio/multi-layer-engine.js";
import { getInstrumentTrimGain } from "../src/audio/native-pcm-engine.js";
import { getPerformancePresetGroups } from "../src/components/hud/hud-preset-catalog.js";

describe("Patch & Combi Quality Regressions", () => {
  it("gives R&B E.Piano (A015) a distinct bank from Studio Stage EP (A020)", () => {
    const a015 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A015");
    const a020 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A020");
    expect(a015).toBeTruthy();
    expect(a020).toBeTruthy();

    const r15 = resolveTritonProgram(a015);
    const r20 = resolveTritonProgram(a020);
    expect(r15).toEqual({ type: "pcm", instKey: "electric_piano_2" });
    expect(r20).toEqual({ type: "pcm", instKey: "electric_piano_1" });
    expect(r15.instKey).not.toBe(r20.instKey);
  });

  it("routes Juno, Harmonica, M1 Solo Synth, and Y-EOS analog leads/pads/basses to native VA", () => {
    const vaIds = [
      "A033",
      "M038",
      "YEOS09",
      "YEOS11",
      "YEOS12",
      "YEOS13",
      "YEOS14",
      "YEOS15",
      "YEOS21",
      "YEOS22",
      "YEOS37",
      "YEOS43",
      "YEOS44",
      "YEOS46",
      "AMB04",
    ];
    const allProgs = Object.values(TRITON_BANKS).flatMap((b) => b.programs || []);
    for (const id of vaIds) {
      const prog = allProgs.find((p) => p.id === id);
      expect(prog, `Missing program ${id}`).toBeTruthy();
      const resolved = resolveTritonProgram(prog);
      expect(resolved?.type, `${id} should route to VA`).toBe("va");
    }
  });

  it("exposes Solo Violin and unlocked 88-key studio instruments in USER_A + studio drum kits in PERCUSSION", () => {
    const expectedUserA = [
      ["A052", "violin"],
      ["A053", "cello"],
      ["A054", "clarinet"],
      ["A055", "trombone"],
      ["A056", "muted_trumpet"],
      ["A057", "church_organ"],
      ["A058", "steel_drums"],
      ["A059", "overdriven_guitar"],
    ];
    for (const [id, instKey] of expectedUserA) {
      const p = TRITON_BANKS.USER_A.programs.find((x) => x.id === id);
      expect(p, `Missing ${id}`).toBeTruthy();
      expect(resolveTritonProgram(p)).toEqual({ type: "pcm", instKey });
    }

    const expectedDrums = [
      "PRC13",
      "PRC14",
      "PRC15",
      "PRC16",
      "PRC17",
      "PRC18",
      "PRC19",
    ];
    for (const id of expectedDrums) {
      const p = TRITON_BANKS.PERCUSSION.programs.find((x) => x.id === id);
      expect(p, `Missing drum kit ${id}`).toBeTruthy();
    }
  });

  it("maps M1 Fretless, Pan Flute, Drums #1, Nimbus, Dream Pad, 12-String, and Koto to distinct real banks", () => {
    const m1 = TRITON_BANKS.KORG_M1.programs;
    const check = (id, instKey) => {
      const p = m1.find((x) => x.id === id);
      expect(p, `Missing ${id}`).toBeTruthy();
      expect(resolveTritonProgram(p)).toEqual({ type: "pcm", instKey });
    };
    check("M006", "sc55_fretless_bass");
    check("M008", "roland_u20_shakuhachi");
    check("M009", "bank_mth_power");
    check("M013", "roland_space_voice");
    check("M020", "roland_sc55_warm_pad");
    check("M024", "x5d_12_string");
    check("M034", "x5d_warm_koto");
  });

  it("strips accidental +1 oct string layers from non-pad Y_EOS patches and keeps Combis free of duplicates/drums/shouts", () => {
    const stripped = ["YEOS40", "YEOS41", "YEOS42", "YEOS49", "YEOS50", "YEOS52", "YEOS53", "YEOS54"];
    for (const id of stripped) {
      const p = TRITON_BANKS.Y_EOS.programs.find((x) => x.id === id);
      expect(p?.layer, `${id} should not carry accidental string layer`).toBeUndefined();
    }

    const surf = COMBI_PRESETS.synthesizer_you_surf;
    expect(surf.layers.map((l) => l.inst)).not.toContain("tr808_kit");

    const pad = COMBI_PRESETS.synthesizer_you_pad;
    expect(pad.layers.map((l) => l.inst)).not.toContain("vox_yeah");

    for (const cid of ["rooftop_cathedral", "ambient_space", "sun_rai_street"]) {
      const activeInsts = COMBI_PRESETS[cid].layers.filter((l) => l.enabled !== false).map((l) => l.inst);
      expect(new Set(activeInsts).size, `${cid} has duplicate active layer inst`).toBe(activeInsts.length);
    }
  });

  it("applies calibrated RMS loudness trims (boosts quiet grand piano/slap bass, tames hot square synths)", () => {
    expect(getInstrumentTrimGain("acoustic_grand_piano")).toBeGreaterThan(1.15);
    expect(getInstrumentTrimGain("slap_bass_1")).toBeGreaterThan(1.15);
    expect(getInstrumentTrimGain("eos_square2")).toBeLessThan(0.45);
    expect(getInstrumentTrimGain("eos_extacy")).toBeLessThan(0.5);
  });

  it("preserves dedicated banks, differentiates duplicate programs/combis, and keeps HUD presets unique", () => {
    const resolveBankKey = MultiLayerEngine.prototype.resolveBankKey;
    expect(resolveBankKey("x5d_east_africa")).toBe("x5d_east_africa");
    expect(resolveBankKey("juno_kalimba_lofi")).toBe("kalimba");

    const allProgs = Object.values(TRITON_BANKS).flatMap((b) => b.programs || []);
    const byId = (id) => allProgs.find((p) => p.id === id);

    expect(resolveTritonProgram(byId("KX_SAMBA_03"))).toEqual({ type: "pcm", instKey: "sc55_samba_ep" });
    expect(resolveTritonProgram(byId("KX_LOFI_01"))).toEqual({ type: "pcm", instKey: "sc55_lofi_rhodes" });
    expect(resolveTritonProgram(byId("YEOS36"))).toEqual({ type: "pcm", instKey: "sf_x5d_rock_organ" });
    expect(resolveTritonProgram(byId("B001"))?.instKey).not.toBe("sf_x5d_rock_organ");
    expect(byId("AMB04").osc2).not.toBe(byId("YEOS46").osc2);

    const activeInsts = (id) => COMBI_PRESETS[id].layers.filter((l) => l.enabled !== false).map((l) => l.inst);
    expect(activeInsts("ballad_master")).not.toEqual(activeInsts("whitney_ballad"));
    expect(activeInsts("shimmer_worship_celestial")).not.toEqual(activeInsts("celestial_worship"));
    expect(activeInsts("shreddage_arena")).not.toEqual(activeInsts("hard_rock_shred"));

    const hudIds = getPerformancePresetGroups().flatMap((g) => g.items.map((item) => item.id));
    expect(new Set(hudIds).size).toBe(hudIds.length);

    // Keep 88-key looped SF banks (avoid chopped/repeating/sluggish SC-55 & Juno banks) and verified smooth EP upgrades
    expect(resolveBankKey("sax_genuine_solo")).toBe("alto_sax");
    expect(resolveBankKey("sax_sensual")).toBe("tenor_sax");
    expect(resolveBankKey("sax_funk_stab")).toBe("alto_sax");
    expect(resolveBankKey("sax_fall")).toBe("soprano_sax");
    expect(resolveBankKey("sax_scoop")).toBe("alto_sax");
    expect(resolveTritonProgram(byId("A025"))).toEqual({ type: "pcm", instKey: "sc55_phantom_ep" });
    expect(resolveTritonProgram({ id: "A025", name: "Phantom Of Tine", category: "Electric Piano" })).toEqual({
      type: "pcm",
      instKey: "sc55_phantom_ep",
    });
    expect(getInstrumentTrimGain("abletunes_upright_piano")).toBeLessThanOrEqual(0.8);
    expect(getInstrumentTrimGain("abletunes_upright_piano")).toBeCloseTo(0.78, 5);
    expect(getInstrumentTrimGain("abletunes_upright")).toBeLessThanOrEqual(0.8);
    expect(getInstrumentTrimGain("abletunes_upright")).toBeCloseTo(0.78, 5);
    expect(resolveTritonProgram(byId("A006"))).toEqual({ type: "pcm", instKey: "sc55_vintage_ep" });
    expect(resolveTritonProgram(byId("KX_STUDIO_02"))).toEqual({ type: "pcm", instKey: "rhodes_stage_mp3" });
    expect(resolveTritonProgram(byId("KX_JAZZ_03"))).toEqual({ type: "pcm", instKey: "vibraphone" });
    expect(resolveTritonProgram(byId("KX_SAMBA_01"))).toEqual({ type: "pcm", instKey: "acoustic_guitar_nylon" });

    const slideGuitar = byId("A059");
    expect(slideGuitar?.name).toBe("Bottleneck Slide Guitar");
    expect(slideGuitar?.category).toBe("Guitar");
    expect(resolveTritonProgram(slideGuitar)).toEqual({ type: "pcm", instKey: "overdriven_guitar" });

    const theWest = byId("X5D_37");
    expect(theWest?.name).toBe("🌅 X5D The West (Cinematic Pad)");
    expect(theWest?.category).toBe("Synth Pad");
    expect(resolveTritonProgram(theWest)).toEqual({ type: "pcm", instKey: "x5d_the_west" });

    const dx7Programs = [
      ["A060", "dx7_galaxy_ep5"],
      ["A061", "dx7_galaxy_ep1"],
      ["A062", "dx7_galaxy_ep3"],
      ["A063", "dx7_galaxy_ep4"],
      ["A064", "dx7_galaxy_ep7"],
      ["A065", "dx7_epiano_1"],
      ["A066", "dx7_chime_voice"],
      ["A067", "dx7_shimmer"],
      ["A068", "dx7_lyle_mays"],
      ["A069", "dx7_wurlitzer"],
      ["A070", "dx7_solid_bass"],
      ["A071", "dx7_synth_brass"],
      ["A072", "roland_juno_strings"],
    ];
    for (const [id, instKey] of dx7Programs) {
      const p = TRITON_BANKS.USER_A.programs.find((x) => x.id === id);
      expect(p, `Missing DX7 program ${id}`).toBeTruthy();
      expect(resolveTritonProgram(p)).toEqual({ type: "pcm", instKey });
      expect(resolveBankKey(instKey)).toBe(instKey);
      const trim = getInstrumentTrimGain(instKey);
      expect(trim).toBeGreaterThanOrEqual(0.5);
      expect(trim).toBeLessThanOrEqual(1.05);
    }

    const dx7Stack = COMBI_PRESETS.dx7_80s_ballad_stack;
    expect(dx7Stack).toBeTruthy();
    const stackActiveInsts = dx7Stack.layers.filter((l) => l.enabled !== false).map((l) => l.inst);
    expect(stackActiveInsts).toEqual(["dx7_galaxy_ep5", "dx7_shimmer", "dx7_synth_brass"]);
    expect(new Set(stackActiveInsts).size).toBe(stackActiveInsts.length);
  });
});
