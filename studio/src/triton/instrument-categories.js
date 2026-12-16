/**
 * Shared instrument category classifier for SoundGig Studio's Main Patch Browser
 * and cross-bank Patch Search Sheet. Keeps underlying program IDs, banks, and
 * Saved FX keys intact while grouping all 365 solo programs + 72 Combis into
 * 11 musician-friendly categories.
 */

export const CANONICAL_SOLO_BANK_IDS = [
  "USER_A",
  "KORG_M1",
  "Y_EOS",
  "EDM_CLUB",
  "PERCUSSION",
  "CINEMATIC_FX",
];

export const INSTRUMENT_CATEGORIES = [
  {
    id: "grand_piano",
    label: "Grand Piano",
    shortDesc: "Grands & Uprights",
    icon: "piano",
  },
  {
    id: "electric_piano",
    label: "Electric Piano",
    shortDesc: "Rhodes, Dyno & DX7",
    icon: "zap",
  },
  {
    id: "organ",
    label: "Organ",
    shortDesc: "B3, Church & Wurlitzer",
    icon: "sliders",
  },
  {
    id: "brass",
    label: "Brass",
    shortDesc: "Trumpet, Horn & Synth",
    icon: "volume",
  },
  {
    id: "woodwinds",
    label: "Woodwinds",
    shortDesc: "Sax, Flute & Clarinet",
    icon: "wind",
  },
  {
    id: "strings_guitar_bass",
    label: "Strings / Gtr / Bass",
    shortDesc: "Orch, Guitars & Sub",
    icon: "music",
  },
  {
    id: "synth_pads",
    label: "Synth & Pads",
    shortDesc: "Leads, Plucks & Pads",
    icon: "synth",
  },
  {
    id: "bells",
    label: "Bells & Mallets",
    shortDesc: "Vibes, Steelpan & Chimes",
    icon: "bell",
  },
  {
    id: "drums",
    label: "Drums & Perc",
    shortDesc: "Kits & Percussion",
    icon: "drum",
  },
  {
    id: "layered",
    label: "Layered",
    shortDesc: "4-Timbre Combis",
    icon: "layers",
  },
  {
    id: "vox_sfx",
    label: "SFX, Vox & Cinema",
    shortDesc: "Choir, Voices & FX",
    icon: "mic",
  },
];

export const LEGACY_SEARCH_CATEGORY_ALIASES = {
  combi: "layered",
  ep: "electric_piano",
  piano: "grand_piano",
  pad: "synth_pads",
  lead: "synth_pads",
  strings: "strings_guitar_bass",
  bass: "strings_guitar_bass",
  organ: "organ",
  brass: "brass",
  drums: "drums",
};

const VALID_CATEGORY_IDS = new Set(INSTRUMENT_CATEGORIES.map((c) => c.id));

/**
 * Checks whether `id` is a canonical instrument category ID.
 * @param {string | null | undefined} id
 * @returns {boolean}
 */
export function isValidInstrumentCategory(id) {
  return typeof id === "string" && VALID_CATEGORY_IDS.has(id);
}

/**
 * Normalizes a category key (including legacy search sheet keys like `"ep"` or `"combi"`).
 * @param {string | null | undefined} categoryKey
 * @returns {string}
 */
export function normalizeInstrumentCategoryKey(categoryKey) {
  const key = String(categoryKey || "all").trim().toLowerCase();
  if (key === "all") return "all";
  return LEGACY_SEARCH_CATEGORY_ALIASES[key] || key;
}

/**
 * Classifies any solo program or Combi into one of the 11 `INSTRUMENT_CATEGORIES` IDs.
 * @param {{ id?: string, name?: string, category?: string, bankId?: string, _sourceBankId?: string, inst?: string, instId?: string, resolved_inst?: string, resolvedInst?: string } | null | undefined} patch
 * @returns {string}
 */
export function classifyPatchInstrument(patch) {
  if (!patch) return "synth_pads";

  const bankId = String(patch._sourceBankId || patch.bankId || "").toUpperCase();
  const name = String(patch.name || "");
  const cat = String(patch.category || "");
  const inst = String(
    patch.resolved_inst || patch.resolvedInst || patch.instId || patch.inst || "",
  ).toLowerCase();

  if (bankId === "COMBI") return "layered";

  if (
    bankId === "PERCUSSION" ||
    /drum|percussion|\bkit\b/i.test(cat) ||
    /\bdrum\b|\bkit\b|\bperc\b/i.test(name)
  ) {
    return "drums";
  }

  if (
    bankId === "CINEMATIC_FX" ||
    /cinematic|festival fx|human voices|vocal|choir|nature|sfx/i.test(cat)
  ) {
    return "vox_sfx";
  }

  // Wurlitzer 216 Theatre Pipe Organ stops (Chrysoglott bell stop goes to Bells; dx7_wurlitzer stays EP)
  if (inst === "wurlitzer_chrysoglott") return "bells";
  if (inst.startsWith("wurlitzer_")) return "organ";

  if (
    /bell|mallet/i.test(cat) ||
    (!/\bep\b|\bpiano\b|\bdyno\b/i.test(name) &&
      /steelpan|vibra|vibe|marimba|chime|glock|celesta|kalimba|\bbells?\b/i.test(
        name,
      ))
  ) {
    return "bells";
  }

  if (
    /electric piano|electric grand|\bclav/i.test(cat) ||
    /rhodes|roads|dyno|e\.?\s*p(?:iano)?\b|epiano|clavi|wurli|tine|galaxy ep/i.test(
      name,
    )
  ) {
    return "electric_piano";
  }

  if (
    /piano/i.test(cat) ||
    /\bpiano\b|\bgrand\b|\bupright\b/i.test(name)
  ) {
    return "grand_piano";
  }

  if (
    /organ/i.test(cat) ||
    /\borgan\b|\bb3\b|\bhammond\b|\bdrawbar\b/i.test(name)
  ) {
    return "organ";
  }

  if (
    /brass/i.test(cat) ||
    /\bbrass\b|\btrumpet\b|\btrombone\b|\bhorn\b|\bflugel/i.test(name)
  ) {
    return "brass";
  }

  if (
    /woodwind|\bsax\b|\bflute\b/i.test(cat) ||
    /\bsax\b|\bflute\b|\bclarinet\b|\bshakuhachi\b|\boboe\b|\bbassoon\b/i.test(
      name,
    )
  ) {
    return "woodwinds";
  }

  if (
    /string|guitar|bass|\bsub\b|ethnic|orchestral/i.test(cat) ||
    /\bbass\b|\b808\b|guitar|violin|cello|string|koto|sitar|harp/i.test(name)
  ) {
    return "strings_guitar_bass";
  }

  return "synth_pads";
}
