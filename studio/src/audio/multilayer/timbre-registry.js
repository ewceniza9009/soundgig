/**
 * Unified combi timbre catalog and user-imported bank registry.
 * Extracted verbatim from multi-layer-engine.js and re-exported there.
 */

import { INST_ALIASES } from "../native-pcm-engine.js";
import {
  getTritonProgramById,
  getTritonBankName,
  getTritonPcmEntries,
  getTritonVaPrograms,
} from "../../triton/combi-timbres.js";
import { HD_SOUNDBANKS } from "../soundbanks.js";

// Unified combi timbre catalog: HD workstation banks + every Triton tab bank
// (M1/PCM programs resolve to a real PCM/SFX instrument, VA programs route to
// their genuine Triton VA oscillator voice). Kept here so the engine and the
// picker UI read from one source of truth.
export const COMBI_TIMBRES = (() => {
  const out = [];
  const seenValues = new Set();
  const seenNames = new Set();

  Object.values(HD_SOUNDBANKS).forEach((inst) => {
    if (seenValues.has(inst.id)) return;
    seenValues.add(inst.id);
    seenNames.add(inst.name.toLowerCase());
    out.push({
      value: inst.id,
      name: inst.name,
      category: inst.category,
      bank: "PCM WORKSTATION",
      kind: "pcm",
      code: "",
    });
  });
  getTritonPcmEntries().forEach((entry) => {
    if (HD_SOUNDBANKS[entry.instKey] || seenValues.has(entry.instKey)) return;
    const nameKey = entry.name.toLowerCase();
    if (seenNames.has(nameKey)) return;
    seenValues.add(entry.instKey);
    seenNames.add(nameKey);
    out.push({
      value: entry.instKey,
      name: entry.name,
      category: entry.category,
      bank: getTritonBankName(entry.bank),
      kind: "pcm",
      code: entry.id,
    });
  });
  getTritonVaPrograms().forEach((prog) => {
    const val = "va:" + prog.id;
    if (seenValues.has(val)) return;
    const nameKey = prog.name.toLowerCase();
    if (seenNames.has(nameKey)) return;
    seenValues.add(val);
    seenNames.add(nameKey);
    out.push({
      value: val,
      name: prog.name,
      category: prog.category || "VA Synth",
      bank: getTritonBankName(prog.bank),
      kind: "va",
      code: prog.id,
    });
  });
  // Picker order: the playable singles (pianos, keys, strings, brass,
  // woodwinds, mallets, organs, voices) come FIRST and the EDM/FX/percussion
  // banks come LAST. The combi picker shows the first 60 rows with no search
  // query — the old map order (Animal/Bloom EDM spread first in
  // HD_SOUNDBANKS) swarmed it with EDM entries and buried the sax/vibes-style
  // singles past the cap (measured complaint).
  const CATEGORY_ORDER = [
    "Acoustic Piano",
    "Electric Piano",
    "Organ",
    "Organ & Bass",
    "Organ & Pad",
    "Strings",
    "Strings & Choir",
    "Brass",
    "Woodwind",
    "Guitar",
    "Bells & Mallet",
    "Bells & Pad",
    "Bass & Sub",
    "Synth Pad",
    "Synth",
    "Human Voices",
    "VA Synth",
  ];
  const rank = (cat) => {
    const i = CATEGORY_ORDER.indexOf(cat);
    return i === -1 ? CATEGORY_ORDER.length : i;
  };
  out.sort((a, b) => rank(a.category) - rank(b.category));
  return out;
})();

export function getTimbreDisplayName(instKey, fallbackName = "") {
  if (!instKey) return fallbackName || "Select Timbre";
  if (instKey === "current_stack") return "Follow Current Stack";
  const found = COMBI_TIMBRES.find((t) => t.value === instKey);
  if (found && found.name) return found.name;
  if (typeof instKey === "string" && instKey.startsWith("va:")) {
    const progId = instKey.slice(3);
    const prog = getTritonProgramById(progId);
    if (prog && prog.name) return prog.name;
  }
  const aliased = INST_ALIASES?.[instKey] || instKey;
  if (HD_SOUNDBANKS[aliased]?.name) return HD_SOUNDBANKS[aliased].name;
  if (HD_SOUNDBANKS[instKey]?.name) return HD_SOUNDBANKS[instKey].name;
  return fallbackName || instKey;
}

const USER_BANK_REGISTRY = new Map();

export function getUserBanks() {
  return Array.from(USER_BANK_REGISTRY.values());
}

export function registerUserBank(entry) {
  if (!entry || typeof entry.id !== "string" || !entry.id.startsWith("user_")) {
    return null;
  }
  const id = entry.id.trim();
  const name = String(entry.name || id.replace(/^user_/, "").replace(/_/g, " ")).trim();
  const category = "User Imported";
  const record = { id, name, category };
  USER_BANK_REGISTRY.set(id, record);
  HD_SOUNDBANKS[id] = record;

  const existingIdx = COMBI_TIMBRES.findIndex((t) => t.value === id);
  const timbre = {
    value: id,
    name,
    category,
    bank: "USER",
    kind: "pcm",
    code: id,
  };
  if (existingIdx >= 0) {
    COMBI_TIMBRES[existingIdx] = timbre;
  } else {
    COMBI_TIMBRES.unshift(timbre);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sg-user-banks-changed", { detail: { banks: getUserBanks() } }));
  }
  return record;
}

export function unregisterUserBank(id) {
  if (!id || !id.startsWith("user_")) return false;
  const existed = USER_BANK_REGISTRY.delete(id);
  delete HD_SOUNDBANKS[id];
  const idx = COMBI_TIMBRES.findIndex((t) => t.value === id);
  if (idx >= 0) {
    COMBI_TIMBRES.splice(idx, 1);
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("sg-user-banks-changed", { detail: { banks: getUserBanks() } }));
  }
  return existed || idx >= 0;
}
