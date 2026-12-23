import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { TRITON_BANKS } from "../src/triton/triton-soundbanks.js";
import { resolveTritonProgram } from "../src/triton/combi-timbres.js";
import { audioCore } from "../src/audio/audio-core.js";
import {
  COMBI_PRESETS,
  DEFAULT_COMBI_FX_PRESETS,
  MultiLayerEngine,
} from "../src/audio/multi-layer-engine.js";
import { getInstrumentTrimGain, LAYER_FX_OPTIONS } from "../src/audio/native-pcm-engine.js";
import { rustBridge } from "../src/audio/rust-native-bridge.js";
import { HD_SOUNDBANKS, isPadSound } from "../src/audio/soundbanks.js";
import {
  getPerformancePresetGroups,
  getLayerPickerCatalog,
} from "../src/components/hud/hud-preset-catalog.js";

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

  it("labels A058 as Island Steelpan while keeping the steel_drums bank contract", () => {
    // Display-name-only change: the program must still route to the same
    // steel_drums bank, so the sound is byte-identical after the rename.
    const a058 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A058");
    expect(a058).toBeTruthy();
    expect(a058.name).toBe("Island Steelpan");
    expect(resolveTritonProgram(a058)).toEqual({ type: "pcm", instKey: "steel_drums" });

    // The instrument catalog must carry the same label so the browser does not
    // still advertise the old "Steel Drums" name.
    expect(HD_SOUNDBANKS.steel_drums.name).toBe("Island Steelpan");
    expect(HD_SOUNDBANKS.steel_drums.id).toBe("steel_drums");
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

  it("exposes the verified additive tine and 80s upgrade banks without duplicates or USER_E drift", () => {
    const allProgs = Object.values(TRITON_BANKS).flatMap((b) => b.programs || []);
    const byId = (id) => allProgs.find((p) => p.id === id);
    const resolveBankKey = MultiLayerEngine.prototype.resolveBankKey;

    // Additive USER_A tine/EP upgrades now point at verified distinct, previously
    // unwired banks. resolveBankKey must pass these through unchanged so each
    // program plays its own bank instead of collapsing onto a GM alias.
    const tineUpgrades = [["A073", "korg_electric_piano_1"]];
    for (const [id, instKey] of tineUpgrades) {
      const p = TRITON_BANKS.USER_A.programs.find((x) => x.id === id);
      expect(p, `Missing tine upgrade ${id}`).toBeTruthy();
      expect(resolveTritonProgram(p)).toEqual({ type: "pcm", instKey });
      expect(resolveBankKey(instKey)).toBe(instKey);
    }

    // Additive 80s brass upgrade from already-shipped Juno bank.
    const eightiesUpgrades = [["YEOS55", "juno_brass_stab"]];
    for (const [id, instKey] of eightiesUpgrades) {
      const p = TRITON_BANKS.Y_EOS.programs.find((x) => x.id === id);
      expect(p, `Missing 80s upgrade ${id}`).toBeTruthy();
      expect(resolveTritonProgram(p)).toEqual({ type: "pcm", instKey });
      expect(resolveBankKey(instKey)).toBe(instKey);
    }

    // Verify native assets/triton_programs.json stores only the 6 canonical banks
    // (runtime aliases like USER_E -> Y_EOS are expanded on load) and never
    // reintroduces cloned bank copies, DJ01 Authentic Vinyl Scratch, or dropped banks.
    const here = dirname(fileURLToPath(import.meta.url));
    const jsonPath = resolve(here, "../../assets/triton_programs.json");
    const db = JSON.parse(readFileSync(jsonPath, "utf-8"));
    expect(Object.keys(db.banks).sort()).toEqual([
      "CINEMATIC_FX",
      "EDM_CLUB",
      "KORG_M1",
      "PERCUSSION",
      "USER_A",
      "Y_EOS",
    ]);
    expect(TRITON_BANKS.USER_E).toBe(TRITON_BANKS.Y_EOS);
    expect(
      db.banks.CINEMATIC_FX.programs.some(
        (p) => p.id === "DJ01" || p.name === "Authentic Vinyl Scratch",
      ),
    ).toBe(false);

    const droppedBanks = new Set([
      "jns_rhodes",
      "juno_jazz_ep",
      "sf_x5d_digipiano",
      "juno_80s_polysynth",
      "juno_90s_lead",
      "juno_midnight_ep",
      "juno_tx_ep",
      "juno_x_brass",
      "juno_80s_pizz",
      "eos_mg_square",
      "eos_sweeppad",
      "eos_warmpad",
    ]);
    for (const bankName of Object.keys(db.banks)) {
      for (const p of db.banks[bankName].programs) {
        expect(
          droppedBanks.has(p.instId),
          `${bankName}/${p.id} must not wire dropped bank ${p.instId}`,
        ).toBe(false);
      }
    }

    // The tine patches the owner already likes must keep their exact routing.
    const preserved = [
      ["A015", "electric_piano_2"],
      ["A020", "electric_piano_1"],
      ["A025", "sc55_phantom_ep"],
      ["A069", "dx7_wurlitzer"],
      ["A085", "roland_juno_strings"],
    ];
    for (const [id, instKey] of preserved) {
      expect(resolveTritonProgram(byId(id)), `${id} routing changed`).toEqual({ type: "pcm", instKey });
    }

    // Program ids and display slots must stay unique within each touched bank
    // after the append. (The repo intentionally reuses program ids across
    // banks, so uniqueness is asserted per bank, not globally.)
    const userIds = TRITON_BANKS.USER_A.programs.map((p) => p.id);
    expect(new Set(userIds).size).toBe(userIds.length);
    const eosIds = TRITON_BANKS.Y_EOS.programs.map((p) => p.id);
    expect(new Set(eosIds).size).toBe(eosIds.length);
    const userNums = TRITON_BANKS.USER_A.programs.map((p) => p.num);
    expect(new Set(userNums).size).toBe(userNums.length);
    const eosNums = TRITON_BANKS.Y_EOS.programs.map((p) => p.num);
    expect(new Set(eosNums).size).toBe(eosNums.length);
  });

  it("exposes the 8 Mighty Wurlitzer 216 Theatre Organ stops (A074-A081) and Combi", () => {
    const expected = [
      ["A074", "wurlitzer_tibia_clausa"],
      ["A075", "wurlitzer_tibia_straight"],
      ["A076", "wurlitzer_vox_humana"],
      ["A077", "wurlitzer_diapason"],
      ["A078", "wurlitzer_viol_string"],
      ["A079", "wurlitzer_concert_flute"],
      ["A080", "wurlitzer_tuba_horn"],
      ["A081", "wurlitzer_chrysoglott"],
    ];
    for (const [progId, bankId] of expected) {
      const prog = TRITON_BANKS.USER_A.programs.find((p) => p.id === progId);
      expect(prog, `Missing ${progId}`).toBeTruthy();
      expect(resolveTritonProgram(prog)).toEqual({ type: "pcm", instKey: bankId });
      expect(MultiLayerEngine.prototype.resolveBankKey(bankId)).toBe(bankId);
      expect(HD_SOUNDBANKS[bankId], `Missing HD_SOUNDBANKS.${bankId}`).toBeTruthy();
      expect(prog.attack).toBeGreaterThan(0);
      expect(prog.release).toBeGreaterThan(0.3);
      expect(getInstrumentTrimGain(bankId)).toBeLessThan(0.85);
    }
    const tibia = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A074");
    expect(tibia.ifx).not.toContain("Rotary");

    const combi = COMBI_PRESETS.wurlitzer_mighty_216_full;
    expect(combi).toBeTruthy();
    const activeInsts = combi.layers.filter((l) => l.enabled !== false).map((l) => l.inst);
    expect(activeInsts).toEqual([
      "wurlitzer_tibia_clausa",
      "wurlitzer_vox_humana",
      "wurlitzer_diapason",
      "wurlitzer_viol_string",
    ]);
    expect(new Set(activeInsts).size).toBe(4);
  });

  it("delivers authentic Sun Rai San Francisco Street Rhodes in sun_rai_street Combi", () => {
    const combi = COMBI_PRESETS.sun_rai_street;
    expect(combi).toBeTruthy();
    const activeInsts = combi.layers.filter((l) => l.enabled !== false).map((l) => l.inst);
    expect(activeInsts).toEqual(["rhodes_stage_mp3", "x5d_velo_roads", "dx7_shimmer"]);
    const bassLayer = combi.layers.find((l) => l.inst === "synth_bass_1");
    expect(bassLayer?.enabled).toBe(false);
  });

  it("exposes A083 01W Dyno Piano and the 6 Montage-style 90s Dyno ballad Combis", () => {
    const a083 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A083");
    expect(a083).toBeTruthy();
    expect(a083.name).toBe("01W Dyno Piano");
    expect(resolveTritonProgram(a083)).toEqual({ type: "pcm", instKey: "x5d_super_ep" });

    for (const cid of [
      "korg_01w_dyno_dx",
      "korg_01w_dyno_sbell",
      "korg_01w_dyno_pad",
      "korg_90s_piano_dream",
      "korg_audiolounge_affair",
      "korg_crystal_affair",
    ]) {
      const combi = COMBI_PRESETS[cid];
      expect(combi, `Missing Combi ${cid}`).toBeTruthy();
      const activeInsts = combi.layers.filter((l) => l.enabled !== false).map((l) => l.inst);
      expect(activeInsts.length).toBeGreaterThanOrEqual(3);
      expect(new Set(activeInsts).size, `${cid} duplicate active layer`).toBe(activeInsts.length);
    }
  });

  it("exposes Versace on the Floor & True (83) programs, Warm Pads picker entry, and Combis", () => {
    const a084 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A084");
    expect(a084).toBeTruthy();
    expect(a084.name).toBe("Versace Silk Lead");
    expect(a084.glide).toBeGreaterThanOrEqual(0.045);
    expect(resolveTritonProgram(a084).type).toBe("va");

    const a085 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A085");
    expect(a085).toBeTruthy();
    expect(a085.name).toBe("True 83 Velvet Pad");
    expect(a085.attack).toBeGreaterThanOrEqual(0.3);
    expect(resolveTritonProgram(a085)).toEqual({ type: "pcm", instKey: "roland_juno_strings" });
    expect(isPadSound("roland_juno_strings")).toBe(true);
    expect(isPadSound("va:A085")).toBe(true);

    const pickerCatalog = getLayerPickerCatalog();
    const truePadItem = pickerCatalog.find((entry) => entry.id === "roland_juno_strings");
    expect(truePadItem).toBeTruthy();
    expect(truePadItem?.tabId).toBe("warm_pads");

    for (const cid of [
      "versace_dx7_ballad",
      "versace_live_split",
      "true_83_ballad_stack",
    ]) {
      const combi = COMBI_PRESETS[cid];
      expect(combi, `Missing Combi ${cid}`).toBeTruthy();
      const activeInsts = combi.layers.filter((l) => l.enabled !== false).map((l) => l.inst);
      expect(activeInsts.length).toBeGreaterThanOrEqual(3);
      expect(new Set(activeInsts).size, `${cid} duplicate active layer`).toBe(activeInsts.length);
    }

    const trueStackInsts = COMBI_PRESETS.true_83_ballad_stack.layers.map((l) => l.inst);
    expect(trueStackInsts).toEqual([
      "roland_sc55_warm_pad",
      "roland_juno_strings",
      "x5d_solar_flare",
      "electric_piano_1",
    ]);

    const split = COMBI_PRESETS.versace_live_split;
    const leadLayer = split.layers.find((l) => l.inst === "va:A084");
    const chordLayer = split.layers.find((l) => l.inst === "dx7_epiano_1");
    expect(leadLayer?.minNote).toBe(60);
    expect(chordLayer?.maxNote).toBe(59);
  });

  it("PAD ON / Dual Layer preserves Layer 0 main sound cleanly without stale split/VA/mute leaks", async () => {
    const prevWindow = globalThis.window;
    if (!globalThis.window) globalThis.window = /** @type {any} */ ({});
    const initSpy = vi.spyOn(audioCore, "init").mockImplementation(() => null);
    try {
      const mle = new MultiLayerEngine();
      await mle.setCombiPreset("versace_live_split");
      expect(mle.layers[0].vaProg).toBeTruthy();
      expect(mle.layers[0].minNote).toBe(60);
      expect(mle.layers[1].maxNote).toBe(59);

      mle.setSingleInstrument("electric_piano_1");
      mle.setDualLayerInstrument("roland_sc55_warm_pad");
      mle.setDualLayerEnabled(true);

      const syncedLayers = rustBridge._buildBaseLayers(mle, 0, 127);
      expect(syncedLayers.length).toBe(2);
      expect(syncedLayers[0]).toMatchObject({
        inst: "electric_piano_1",
        vaProgId: null,
        enabled: true,
        mute: false,
        keyLow: 0,
        keyHigh: 127,
      });
      expect(syncedLayers[1]).toMatchObject({
        inst: "roland_sc55_warm_pad",
        vaProgId: null,
        enabled: true,
        mute: false,
        keyLow: 0,
        keyHigh: 127,
      });

      const a084 = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A084");
      mle.setTritonVaProgram(a084);
      mle.setDualLayerEnabled(true);
      const vaPlusPadLayers = rustBridge._buildBaseLayers(mle, 0, 127);
      expect(vaPlusPadLayers.length).toBe(2);
      expect(vaPlusPadLayers[0].vaProgId).toBe("A084");
      expect(vaPlusPadLayers[1].inst).toBe("roland_sc55_warm_pad");

      mle.setDualLayerEnabled(false);
      expect(mle.isTritonVaMode).toBe(true);
      expect(mle.activeTritonVaProg?.id).toBe("A084");
    } finally {
      initSpy.mockRestore();
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });

  it("includes the Locked Out of Heaven pack (A086-A088, 2 Combis, and single locked_out_heaven FX preset)", () => {
    const userA = TRITON_BANKS.USER_A.programs;
    const expectedSolo = [
      ["A086", "x5d_chorusclavi"],
      ["A087", "dx7_synth_brass"],
      ["A088", "x5d_rock_organ"],
    ];
    for (const [id, instKey] of expectedSolo) {
      const prog = userA.find((p) => p.id === id);
      expect(prog, `Missing ${id}`).toBeTruthy();
      expect(resolveTritonProgram(prog)).toEqual({ type: "pcm", instKey });
    }

    const stack = COMBI_PRESETS.locked_out_heaven_stack;
    expect(stack).toBeTruthy();
    const stackActive = stack.layers.filter((l) => l.enabled !== false).map((l) => l.inst);
    expect(stackActive.length).toBe(4);
    expect(new Set(stackActive).size).toBe(4);
    expect(DEFAULT_COMBI_FX_PRESETS.locked_out_heaven_stack).toBe("locked_out_heaven");

    const split = COMBI_PRESETS.locked_out_heaven_split;
    expect(split).toBeTruthy();
    expect(split.layers.some((l) => l.minNote === 60)).toBe(true);
    expect(split.layers.some((l) => l.maxNote === 59)).toBe(true);
    expect(DEFAULT_COMBI_FX_PRESETS.locked_out_heaven_split).toBe("locked_out_heaven");

    const fxMgrPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../src/audio/fx-rack-manager.js",
    );
    const fxMgrSrc = readFileSync(fxMgrPath, "utf8");
    const matches = fxMgrSrc.match(/case\s+"locked_out_heaven":/g) || [];
    expect(matches.length).toBe(1);
  });

  it("keeps zero duplicate PCM banks across canonical solo programs and zero duplicate Combis", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const jsonPath = resolve(here, "../../assets/triton_programs.json");
    const db = JSON.parse(readFileSync(jsonPath, "utf-8"));

    const seenPcm = new Map();
    const dupPcm = [];
    for (const [bankId, bank] of Object.entries(db.banks)) {
      for (const prog of bank.programs) {
        if (prog.resolved_va) continue;
        const inst = prog.resolved_inst || prog.instId || prog.inst;
        if (!inst) continue;
        if (seenPcm.has(inst)) {
          dupPcm.push(`${inst}: ${seenPcm.get(inst)} == ${bankId}/${prog.id}`);
        } else {
          seenPcm.set(inst, `${bankId}/${prog.id}`);
        }
      }
    }
    expect(dupPcm, "Duplicate PCM solo programs found").toEqual([]);

    const seenCombi = new Map();
    const dupCombi = [];
    for (const combi of Object.values(db.combis)) {
      const sig = (combi.layers || [])
        .filter((l) => l.enabled !== false)
        .map((l) => `${l.inst}@${l.oct || 0}[${l.minNote ?? 0}-${l.maxNote ?? 127}]`)
        .sort()
        .join("+");
      if (seenCombi.has(sig)) {
        dupCombi.push(`${seenCombi.get(sig)} == ${combi.id}`);
      } else {
        seenCombi.set(sig, combi.id);
      }
    }
    expect(dupCombi, "Duplicate Combi layer sets found").toEqual([]);
  });
});

describe("80s Icons & Modern Pop/Funk Combis + Stage EDIT Zone Controls", () => {
  const newCombiIds = [
    "rule_the_world_80s",
    "prince_1999_brass",
    "mj_thriller_nights",
    "bruno_24k_magic_funk",
    "silk_sonic_velvet",
    "espresso_disco_pop",
    "levitating_nu_disco",
  ];

  it("registers all 7 new 80s & Modern Pop/Funk combis with valid banks and HUD entries", () => {
    const groups = getPerformancePresetGroups();
    expect(groups).toHaveLength(6);
    const hudIds = new Set(groups.flatMap((g) => g.items.map((item) => item.id)));
    for (const id of newCombiIds) {
      const combi = COMBI_PRESETS[id];
      expect(combi, `Missing COMBI_PRESETS.${id}`).toBeTruthy();
      expect(combi.layers).toHaveLength(4);
      for (const layer of combi.layers) {
        if (!layer.inst.startsWith("va:")) {
          expect(HD_SOUNDBANKS[layer.inst], `Invalid inst ${layer.inst} in ${id}`).toBeTruthy();
        }
      }
      expect(hudIds.has(`combi:${id}`), `Missing combi:${id} in HUD catalog`).toBe(true);
    }
  });

  it("uses valid per-layer FX inserts and keeps the 24K talkbox mono", () => {
    for (const id of newCombiIds) {
      const combi = COMBI_PRESETS[id];
      for (const layer of combi.layers) {
        expect(
          Object.hasOwn(LAYER_FX_OPTIONS, layer.fx),
          `Unknown layer FX ${layer.fx} in ${id} (${layer.name})`,
        ).toBe(true);
      }
    }
    // dx7_ep1 enables 0.65 master chorus + 0.35 reverb, which widens the mono talkbox.
    expect(COMBI_PRESETS.bruno_24k_magic_funk.fxPreset).toBe("rnb_ep");
    const talkbox = COMBI_PRESETS.bruno_24k_magic_funk.layers[0];
    expect(talkbox.name).toBe("24K Talkbox Lead");
    expect(talkbox.pan).toBe(0);
    expect(talkbox.fx).toBe("clean");
  });

  it("clamps per-layer key range and velocity range in MultiLayerEngine and exposes controls in Stage EDIT", () => {
    const mle = new MultiLayerEngine();
    mle.setLayerKeyRange(0, 60, 48);
    expect(mle.layers[0].minNote).toBe(48);
    expect(mle.layers[0].maxNote).toBe(60);

    mle.setLayerVelRange(1, 110, 80);
    expect(mle.layers[1].minVel).toBe(80);
    expect(mle.layers[1].maxVel).toBe(110);

    const uiSrc = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../src/components/multi-layer-ui.js"),
      "utf8",
    );
    expect(uiSrc).toContain("layer-pan-slider");
    expect(uiSrc).toContain("layer-key-low");
    expect(uiSrc).toContain("layer-key-high");
    expect(uiSrc).toContain("layer-vel-min");
    expect(uiSrc).toContain("layer-vel-max");
    expect(uiSrc).toContain("setLayerKeyRange");
    expect(uiSrc).toContain("setLayerVelRange");
  });
});
