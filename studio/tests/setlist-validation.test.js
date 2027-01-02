import { describe, it, expect } from "vitest";
import {
  BANK_KEYS,
  BANK_SLOT_TYPES,
  isPlainObject,
  isValidSlot,
  isValidBanksShape,
} from "../src/security/setlist-validation.js";

function makeValidBanks(slotsPerBank = { A: [{}] }) {
  return {
    A: slotsPerBank.A || [],
    B: slotsPerBank.B || [],
    C: slotsPerBank.C || [],
    D: slotsPerBank.D || [],
  };
}

describe("Security: setlist-validation.js", () => {
  it("exports canonical bank keys and slot types", () => {
    expect(BANK_KEYS).toEqual(["A", "B", "C", "D"]);
    expect([...BANK_SLOT_TYPES]).toEqual(["single", "combi", "triton_va"]);
  });

  describe("isPlainObject", () => {
    it("accepts plain objects and rejects null, undefined, primitives, and arrays", () => {
      expect(isPlainObject({})).toBe(true);
      expect(isPlainObject({ a: 1 })).toBe(true);
      expect(isPlainObject(null)).toBe(false);
      expect(isPlainObject(undefined)).toBe(false);
      expect(isPlainObject("str")).toBe(false);
      expect(isPlainObject(42)).toBe(false);
      expect(isPlainObject(true)).toBe(false);
      expect(isPlainObject([])).toBe(false);
    });
  });

  describe("isValidSlot", () => {
    it("rejects non-plain-object slots", () => {
      expect(isValidSlot(null)).toBe(false);
      expect(isValidSlot(undefined)).toBe(false);
      expect(isValidSlot([])).toBe(false);
      expect(isValidSlot("slot")).toBe(false);
    });

    it("accepts empty and fully populated valid slots", () => {
      expect(isValidSlot({})).toBe(true);
      for (const type of BANK_SLOT_TYPES) {
        expect(
          isValidSlot({
            slot: 1,
            type,
            name: "Worship Grand",
            savedAt: "2027-01-02T00:00:00.000Z",
            splitPointMidi: 60,
            masterOctave: 0,
            isCombiMode: type === "combi",
            isSplitMode: false,
            isTritonVaMode: type === "triton_va",
            activeCombiId: "ballad_master",
            activeSingleInst: "grand_piano",
            synthPatchId: "warm_pad",
            instId: "grand_piano",
            synth: "va",
            tritonProgId: "triton:001",
            layers: [{ id: "l1" }],
            splitZones: { lower: {}, upper: {} },
            tritonProg: { id: "001" },
          }),
        ).toBe(true);
      }
      expect(isValidSlot({ name: "x".repeat(200) })).toBe(true);
    });

    it("rejects invalid slot index, type, name, and savedAt", () => {
      expect(isValidSlot({ slot: 0 })).toBe(false);
      expect(isValidSlot({ slot: -1 })).toBe(false);
      expect(isValidSlot({ slot: 1.5 })).toBe(false);
      expect(isValidSlot({ slot: "1" })).toBe(false);

      expect(isValidSlot({ type: "unknown" })).toBe(false);
      expect(isValidSlot({ type: 123 })).toBe(false);

      expect(isValidSlot({ name: 123 })).toBe(false);
      expect(isValidSlot({ name: "x".repeat(201) })).toBe(false);

      expect(isValidSlot({ savedAt: 1700000000 })).toBe(false);
    });

    it("rejects non-finite numeric fields, non-boolean flags, and non-string IDs", () => {
      for (const k of ["splitPointMidi", "masterOctave"]) {
        expect(isValidSlot({ [k]: Number.NaN })).toBe(false);
        expect(isValidSlot({ [k]: Number.POSITIVE_INFINITY })).toBe(false);
        expect(isValidSlot({ [k]: "60" })).toBe(false);
      }

      for (const k of ["isCombiMode", "isSplitMode", "isTritonVaMode"]) {
        expect(isValidSlot({ [k]: "true" })).toBe(false);
        expect(isValidSlot({ [k]: 1 })).toBe(false);
      }

      for (const k of [
        "activeCombiId",
        "activeSingleInst",
        "synthPatchId",
        "instId",
        "synth",
        "tritonProgId",
      ]) {
        expect(isValidSlot({ [k]: 123 })).toBe(false);
        expect(isValidSlot({ [k]: {} })).toBe(false);
      }
    });

    it("rejects invalid layers, splitZones, and tritonProg shapes", () => {
      expect(isValidSlot({ layers: "not-array" })).toBe(false);
      expect(isValidSlot({ layers: Array.from({ length: 33 }, () => ({})) })).toBe(false);
      expect(isValidSlot({ layers: ["bad-layer"] })).toBe(false);
      expect(isValidSlot({ layers: [null] })).toBe(false);
      expect(isValidSlot({ layers: Array.from({ length: 32 }, () => ({})) })).toBe(true);

      expect(isValidSlot({ splitZones: [] })).toBe(false);
      expect(isValidSlot({ splitZones: "zones" })).toBe(false);

      expect(isValidSlot({ tritonProg: [] })).toBe(false);
      expect(isValidSlot({ tritonProg: "prog" })).toBe(false);
    });
  });

  describe("isValidBanksShape", () => {
    it("accepts valid banks across A–D within the 1..256 total slot bound", () => {
      expect(isValidBanksShape(makeValidBanks({ A: [{ name: "Piano" }], B: [{}], C: [{}], D: [{}] }))).toBe(true);
      const maxSlots = Array.from({ length: 64 }, () => ({}));
      expect(isValidBanksShape(makeValidBanks({ A: maxSlots, B: maxSlots, C: maxSlots, D: maxSlots }))).toBe(true);
    });

    it("rejects non-objects, missing bank keys, empty banks, >256 slots, and invalid slots", () => {
      expect(isValidBanksShape(null)).toBe(false);
      expect(isValidBanksShape([])).toBe(false);
      expect(isValidBanksShape("banks")).toBe(false);

      expect(isValidBanksShape({ A: [{}], B: [], C: [] })).toBe(false);
      expect(isValidBanksShape({ A: [{}], B: "bad", C: [], D: [] })).toBe(false);

      expect(isValidBanksShape(makeValidBanks({ A: [] }))).toBe(false);

      const overCap = Array.from({ length: 65 }, () => ({}));
      expect(isValidBanksShape(makeValidBanks({ A: overCap, B: overCap, C: overCap, D: overCap }))).toBe(false);

      expect(isValidBanksShape(makeValidBanks({ A: [{ slot: 0 }] }))).toBe(false);
      expect(isValidBanksShape(makeValidBanks({ D: [null] }))).toBe(false);
    });
  });
});
