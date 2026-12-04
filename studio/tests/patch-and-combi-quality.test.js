import { describe, expect, it } from "vitest";
import { TRITON_BANKS } from "../src/triton/triton-soundbanks.js";
import { resolveTritonProgram } from "../src/triton/combi-timbres.js";
import { COMBI_PRESETS } from "../src/audio/multi-layer-engine.js";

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

  it("routes Juno synth/pad/lead patches to native VA instead of repeating looped samples", () => {
    const junoVaIds = ["YEOS43", "YEOS44", "YEOS46", "AMB04"];
    const allProgs = Object.values(TRITON_BANKS).flatMap((b) => b.programs || []);
    for (const id of junoVaIds) {
      const prog = allProgs.find((p) => p.id === id);
      expect(prog, `Missing program ${id}`).toBeTruthy();
      expect(prog.instId).toBeUndefined();
      const resolved = resolveTritonProgram(prog);
      expect(resolved?.type, `${id} should route to VA`).toBe("va");
    }
  });

  it("exposes Solo Violin (A052) in USER_A wired to the violin bank", () => {
    const violin = TRITON_BANKS.USER_A.programs.find((p) => p.id === "A052");
    expect(violin).toBeTruthy();
    expect(violin.name).toBe("Solo Violin");
    expect(resolveTritonProgram(violin)).toEqual({ type: "pcm", instKey: "violin" });
  });

  it("keeps Combi 009 (synthesizer_you_surf) free of melodic-key drum kits", () => {
    const surf = COMBI_PRESETS.synthesizer_you_surf;
    expect(surf).toBeTruthy();
    const insts = surf.layers.map((l) => l.inst);
    expect(insts).not.toContain("tr808_kit");
    expect(insts).not.toContain("tr909_kit");
    expect(insts).not.toContain("real_drum_kit");
  });

  it("keeps Combi 010 (synthesizer_you_pad) free of novelty vocal shouts", () => {
    const pad = COMBI_PRESETS.synthesizer_you_pad;
    expect(pad).toBeTruthy();
    const insts = pad.layers.map((l) => l.inst);
    expect(insts).not.toContain("vox_yeah");
    expect(insts).toContain("choir_aahs");
  });
});
