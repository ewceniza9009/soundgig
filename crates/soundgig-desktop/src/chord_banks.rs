//! Exact port of `studio/src/components\chord-pads.js` (11 genre banks, 144 studio chord voicings)
//! and `studio/src/utils\chord-detection.js` (real-time chord namer).

#[derive(Debug, Clone, Copy)]
pub struct ChordPadDef {
    pub name: &'static str,
    pub key: &'static str,
    pub notes: &'static [u8],
}

#[derive(Debug, Clone, Copy)]
pub struct ChordGenreBank {
    #[allow(dead_code)]
    pub id: &'static str,
    pub name: &'static str,
    pub chords: &'static [ChordPadDef],
}

pub const CHORD_GENRE_BANKS: &[ChordGenreBank] = &[
    ChordGenreBank {
        id: "basic_chords",
        name: "BASIC CHORDS (LEARN)",
        chords: &[
            ChordPadDef {
                name: "C Maj (C E G)",
                key: "1",
                notes: &[36, 48, 52, 55],
            },
            ChordPadDef {
                name: "C Min (C Eb G)",
                key: "2",
                notes: &[36, 48, 51, 55],
            },
            ChordPadDef {
                name: "C# Maj (C# F G#)",
                key: "3",
                notes: &[37, 49, 53, 56],
            },
            ChordPadDef {
                name: "C# Min (C# E G#)",
                key: "4",
                notes: &[37, 49, 52, 56],
            },
            ChordPadDef {
                name: "D Maj (D F# A)",
                key: "5",
                notes: &[38, 50, 54, 57],
            },
            ChordPadDef {
                name: "D Min (D F A)",
                key: "6",
                notes: &[38, 50, 53, 57],
            },
            ChordPadDef {
                name: "D# Maj (D# G A#)",
                key: "7",
                notes: &[39, 51, 55, 58],
            },
            ChordPadDef {
                name: "D# Min (D# F# A#)",
                key: "8",
                notes: &[39, 51, 54, 58],
            },
            ChordPadDef {
                name: "E Maj (E G# B)",
                key: "9",
                notes: &[40, 52, 56, 59],
            },
            ChordPadDef {
                name: "E Min (E G B)",
                key: "10",
                notes: &[40, 52, 55, 59],
            },
            ChordPadDef {
                name: "F Maj (F A C)",
                key: "11",
                notes: &[41, 53, 57, 60],
            },
            ChordPadDef {
                name: "F Min (F Ab C)",
                key: "12",
                notes: &[41, 53, 56, 60],
            },
            ChordPadDef {
                name: "F# Maj (F# A# C#)",
                key: "13",
                notes: &[42, 54, 58, 61],
            },
            ChordPadDef {
                name: "F# Min (F# A C#)",
                key: "14",
                notes: &[42, 54, 57, 61],
            },
            ChordPadDef {
                name: "G Maj (G B D)",
                key: "15",
                notes: &[43, 55, 59, 62],
            },
            ChordPadDef {
                name: "G Min (G Bb D)",
                key: "16",
                notes: &[43, 55, 58, 62],
            },
            ChordPadDef {
                name: "G# Maj (G# C D#)",
                key: "17",
                notes: &[44, 56, 60, 63],
            },
            ChordPadDef {
                name: "G# Min (G# B D#)",
                key: "18",
                notes: &[44, 56, 59, 63],
            },
            ChordPadDef {
                name: "A Maj (A C# E)",
                key: "19",
                notes: &[45, 57, 61, 64],
            },
            ChordPadDef {
                name: "A Min (A C E)",
                key: "20",
                notes: &[45, 57, 60, 64],
            },
            ChordPadDef {
                name: "A# Maj (A# D F)",
                key: "21",
                notes: &[46, 58, 62, 65],
            },
            ChordPadDef {
                name: "A# Min (A# C# F)",
                key: "22",
                notes: &[46, 58, 61, 65],
            },
            ChordPadDef {
                name: "B Maj (B D# F#)",
                key: "23",
                notes: &[47, 59, 63, 66],
            },
            ChordPadDef {
                name: "B Min (B D F#)",
                key: "24",
                notes: &[47, 59, 62, 66],
            },
        ],
    },
    ChordGenreBank {
        id: "worship_ballad",
        name: "WORSHIP & BALLAD",
        chords: &[
            ChordPadDef {
                name: "D2 (add9)",
                key: "1",
                notes: &[38, 50, 57, 62, 64, 69],
            },
            ChordPadDef {
                name: "G/B",
                key: "2",
                notes: &[35, 47, 55, 59, 62, 67],
            },
            ChordPadDef {
                name: "A/C#",
                key: "3",
                notes: &[37, 49, 57, 61, 64, 69],
            },
            ChordPadDef {
                name: "Bm7",
                key: "4",
                notes: &[35, 47, 54, 59, 62, 66],
            },
            ChordPadDef {
                name: "Gmaj9",
                key: "5",
                notes: &[43, 50, 55, 59, 62, 66],
            },
            ChordPadDef {
                name: "D/F#",
                key: "6",
                notes: &[42, 49, 54, 57, 62, 66],
            },
            ChordPadDef {
                name: "Em7(9)",
                key: "7",
                notes: &[40, 47, 52, 55, 59, 62],
            },
            ChordPadDef {
                name: "A9sus4",
                key: "8",
                notes: &[45, 52, 57, 62, 64, 69],
            },
            ChordPadDef {
                name: "Bm7(add11)",
                key: "9",
                notes: &[35, 47, 52, 57, 59, 64],
            },
            ChordPadDef {
                name: "G(add2)",
                key: "10",
                notes: &[43, 50, 55, 59, 62, 64],
            },
            ChordPadDef {
                name: "A7sus4",
                key: "11",
                notes: &[45, 52, 55, 57, 62, 64],
            },
            ChordPadDef {
                name: "Em11",
                key: "12",
                notes: &[40, 47, 54, 57, 62, 64],
            },
        ],
    },
    ChordGenreBank {
        id: "neo_soul",
        name: "NEO-SOUL",
        chords: &[
            ChordPadDef {
                name: "Cmaj9",
                key: "1",
                notes: &[36, 48, 55, 59, 62, 64],
            },
            ChordPadDef {
                name: "Am11",
                key: "2",
                notes: &[45, 52, 55, 60, 62, 67],
            },
            ChordPadDef {
                name: "Dm9",
                key: "3",
                notes: &[38, 50, 57, 60, 64, 65],
            },
            ChordPadDef {
                name: "G13sus",
                key: "4",
                notes: &[43, 53, 55, 59, 64, 67],
            },
            ChordPadDef {
                name: "Em9",
                key: "5",
                notes: &[40, 52, 59, 62, 66, 67],
            },
            ChordPadDef {
                name: "Fmaj7#11",
                key: "6",
                notes: &[41, 53, 60, 64, 65, 71],
            },
            ChordPadDef {
                name: "E7(#9)",
                key: "7",
                notes: &[40, 52, 58, 62, 67, 75],
            },
            ChordPadDef {
                name: "Abmaj9",
                key: "8",
                notes: &[44, 51, 55, 58, 60, 63],
            },
            ChordPadDef {
                name: "C#m7(9)",
                key: "9",
                notes: &[37, 49, 52, 56, 59, 63],
            },
            ChordPadDef {
                name: "F#m9",
                key: "10",
                notes: &[42, 49, 54, 57, 61, 64],
            },
            ChordPadDef {
                name: "Gmaj13",
                key: "11",
                notes: &[43, 47, 55, 59, 62, 66],
            },
            ChordPadDef {
                name: "Dbmaj9",
                key: "12",
                notes: &[37, 49, 53, 56, 60, 63],
            },
        ],
    },
    ChordGenreBank {
        id: "gospel_praise",
        name: "GOSPEL PRAISE",
        chords: &[
            ChordPadDef {
                name: "Db2 (add9)",
                key: "1",
                notes: &[37, 49, 56, 61, 63, 68],
            },
            ChordPadDef {
                name: "Bbm9",
                key: "2",
                notes: &[46, 53, 56, 60, 65, 68],
            },
            ChordPadDef {
                name: "Gbmaj9",
                key: "3",
                notes: &[42, 49, 54, 58, 61, 65],
            },
            ChordPadDef {
                name: "Ab7(b9)",
                key: "4",
                notes: &[44, 52, 56, 59, 62, 66],
            },
            ChordPadDef {
                name: "Ebm11",
                key: "5",
                notes: &[39, 51, 58, 61, 64, 68],
            },
            ChordPadDef {
                name: "Fm7",
                key: "6",
                notes: &[41, 53, 60, 63, 68, 72],
            },
            ChordPadDef {
                name: "Bb7alt",
                key: "7",
                notes: &[46, 52, 56, 62, 67, 70],
            },
            ChordPadDef {
                name: "Eb9sus",
                key: "8",
                notes: &[39, 51, 58, 61, 65, 70],
            },
            ChordPadDef {
                name: "Ebm9",
                key: "9",
                notes: &[39, 51, 54, 58, 61, 65],
            },
            ChordPadDef {
                name: "Abmaj7#11",
                key: "10",
                notes: &[44, 51, 55, 58, 62, 67],
            },
            ChordPadDef {
                name: "Fm9",
                key: "11",
                notes: &[41, 48, 53, 56, 60, 63],
            },
            ChordPadDef {
                name: "C7(b9)",
                key: "12",
                notes: &[36, 48, 55, 58, 61, 65],
            },
        ],
    },
    ChordGenreBank {
        id: "rnb_90s",
        name: "90s R&B & SOUL",
        chords: &[
            ChordPadDef {
                name: "F#m9",
                key: "1",
                notes: &[42, 49, 54, 57, 61, 64],
            },
            ChordPadDef {
                name: "B13sus",
                key: "2",
                notes: &[35, 47, 54, 57, 61, 66],
            },
            ChordPadDef {
                name: "Emaj9",
                key: "3",
                notes: &[40, 47, 51, 54, 59, 63],
            },
            ChordPadDef {
                name: "C#m11",
                key: "4",
                notes: &[37, 49, 56, 59, 63, 66],
            },
            ChordPadDef {
                name: "Amaj9",
                key: "5",
                notes: &[45, 52, 56, 59, 63, 68],
            },
            ChordPadDef {
                name: "G#m7",
                key: "6",
                notes: &[44, 51, 54, 59, 63, 66],
            },
            ChordPadDef {
                name: "F#m11",
                key: "7",
                notes: &[42, 49, 52, 56, 61, 64],
            },
            ChordPadDef {
                name: "B7(b13)",
                key: "8",
                notes: &[47, 55, 57, 63, 67, 71],
            },
            ChordPadDef {
                name: "Fmaj7",
                key: "9",
                notes: &[41, 53, 57, 60, 64],
            },
            ChordPadDef {
                name: "Dm9",
                key: "10",
                notes: &[38, 50, 57, 60, 64, 65],
            },
            ChordPadDef {
                name: "Dbmaj7",
                key: "11",
                notes: &[37, 49, 53, 56, 60, 63],
            },
            ChordPadDef {
                name: "C#m7",
                key: "12",
                notes: &[37, 49, 52, 56, 59],
            },
        ],
    },
    ChordGenreBank {
        id: "jazz_fusion",
        name: "JAZZ FUSION",
        chords: &[
            ChordPadDef {
                name: "Fmaj9#11",
                key: "1",
                notes: &[41, 48, 55, 60, 64, 65, 71],
            },
            ChordPadDef {
                name: "D7alt",
                key: "2",
                notes: &[38, 50, 56, 60, 64, 68],
            },
            ChordPadDef {
                name: "Gm11",
                key: "3",
                notes: &[43, 50, 53, 57, 62, 65],
            },
            ChordPadDef {
                name: "C13(b9)",
                key: "4",
                notes: &[36, 48, 55, 58, 62, 65, 69],
            },
            ChordPadDef {
                name: "Am9",
                key: "5",
                notes: &[45, 52, 55, 59, 64, 67],
            },
            ChordPadDef {
                name: "Ab7#11",
                key: "6",
                notes: &[44, 50, 56, 62, 66, 70],
            },
            ChordPadDef {
                name: "Dbmaj9",
                key: "7",
                notes: &[37, 49, 56, 60, 63, 68],
            },
            ChordPadDef {
                name: "C7alt",
                key: "8",
                notes: &[48, 54, 58, 62, 66, 70],
            },
            ChordPadDef {
                name: "Em11",
                key: "9",
                notes: &[40, 52, 55, 59, 62, 66],
            },
            ChordPadDef {
                name: "Gb7(#11)",
                key: "10",
                notes: &[42, 49, 55, 58, 62, 67],
            },
            ChordPadDef {
                name: "Bmaj7#11",
                key: "11",
                notes: &[35, 47, 51, 54, 59, 66],
            },
            ChordPadDef {
                name: "Cmaj7#11",
                key: "12",
                notes: &[36, 48, 55, 59, 62, 64],
            },
        ],
    },
    ChordGenreBank {
        id: "pop_anthems",
        name: "POP & ANTHEMS",
        chords: &[
            ChordPadDef {
                name: "C (I)",
                key: "1",
                notes: &[36, 48, 55, 60, 64, 67],
            },
            ChordPadDef {
                name: "G/B (V)",
                key: "2",
                notes: &[35, 47, 55, 59, 62, 67],
            },
            ChordPadDef {
                name: "Am7 (vi)",
                key: "3",
                notes: &[45, 52, 57, 60, 64, 67],
            },
            ChordPadDef {
                name: "Fadd9 (IV)",
                key: "4",
                notes: &[41, 48, 53, 57, 60, 67],
            },
            ChordPadDef {
                name: "Em7 (iii)",
                key: "5",
                notes: &[40, 47, 52, 55, 59, 64],
            },
            ChordPadDef {
                name: "Dm7 (ii)",
                key: "6",
                notes: &[38, 50, 57, 60, 65, 69],
            },
            ChordPadDef {
                name: "Gsus4",
                key: "7",
                notes: &[43, 50, 55, 60, 62, 67],
            },
            ChordPadDef {
                name: "G7 (V7)",
                key: "8",
                notes: &[43, 50, 53, 59, 62, 67],
            },
            ChordPadDef {
                name: "C/E (I6)",
                key: "9",
                notes: &[40, 48, 55, 60, 64],
            },
            ChordPadDef {
                name: "D (II)",
                key: "10",
                notes: &[38, 50, 57, 62, 66, 69],
            },
            ChordPadDef {
                name: "Bb (IV-bVI)",
                key: "11",
                notes: &[34, 46, 53, 58, 62, 65],
            },
            ChordPadDef {
                name: "F#m (iii)",
                key: "12",
                notes: &[42, 54, 57, 61, 66],
            },
        ],
    },
    ChordGenreBank {
        id: "city_pop",
        name: "CITY POP",
        chords: &[
            ChordPadDef {
                name: "Fmaj7",
                key: "1",
                notes: &[41, 48, 53, 57, 60, 64],
            },
            ChordPadDef {
                name: "E7(b9)",
                key: "2",
                notes: &[40, 47, 52, 56, 59, 65],
            },
            ChordPadDef {
                name: "Am9",
                key: "3",
                notes: &[45, 52, 55, 59, 64, 67],
            },
            ChordPadDef {
                name: "Gm7-C7",
                key: "4",
                notes: &[43, 50, 53, 58, 62, 67],
            },
            ChordPadDef {
                name: "Dm9",
                key: "5",
                notes: &[38, 50, 57, 60, 64, 67],
            },
            ChordPadDef {
                name: "G13",
                key: "6",
                notes: &[43, 50, 53, 57, 62, 65],
            },
            ChordPadDef {
                name: "Em7",
                key: "7",
                notes: &[40, 47, 52, 55, 59, 62],
            },
            ChordPadDef {
                name: "A7alt",
                key: "8",
                notes: &[45, 51, 55, 61, 65, 69],
            },
            ChordPadDef {
                name: "C7sus",
                key: "9",
                notes: &[36, 48, 55, 58, 62, 65],
            },
            ChordPadDef {
                name: "F#m11",
                key: "10",
                notes: &[42, 49, 54, 57, 61, 64],
            },
            ChordPadDef {
                name: "D7(add9)",
                key: "11",
                notes: &[38, 50, 54, 57, 62, 64],
            },
            ChordPadDef {
                name: "Bb13",
                key: "12",
                notes: &[46, 53, 57, 60, 65, 69],
            },
        ],
    },
    ChordGenreBank {
        id: "lofi_chill",
        name: "LO-FI CHILL",
        chords: &[
            ChordPadDef {
                name: "Ebmaj9",
                key: "1",
                notes: &[39, 46, 51, 55, 58, 62],
            },
            ChordPadDef {
                name: "Cm11",
                key: "2",
                notes: &[36, 48, 55, 58, 62, 65, 70],
            },
            ChordPadDef {
                name: "Fm9",
                key: "3",
                notes: &[41, 48, 51, 55, 58, 63],
            },
            ChordPadDef {
                name: "Bb13sus",
                key: "4",
                notes: &[46, 53, 56, 60, 65, 68],
            },
            ChordPadDef {
                name: "Gm7",
                key: "5",
                notes: &[43, 50, 53, 58, 62, 65],
            },
            ChordPadDef {
                name: "Abmaj7#11",
                key: "6",
                notes: &[44, 51, 55, 58, 62, 67],
            },
            ChordPadDef {
                name: "G7(#9)",
                key: "7",
                notes: &[43, 49, 53, 58, 66, 70],
            },
            ChordPadDef {
                name: "Bb7(b9)",
                key: "8",
                notes: &[46, 52, 56, 60, 65, 68],
            },
            ChordPadDef {
                name: "Am9",
                key: "9",
                notes: &[45, 52, 55, 59, 64, 67],
            },
            ChordPadDef {
                name: "Fmaj7(9)",
                key: "10",
                notes: &[41, 48, 53, 57, 60, 64],
            },
            ChordPadDef {
                name: "Bmaj7",
                key: "11",
                notes: &[47, 51, 54, 58],
            },
            ChordPadDef {
                name: "C#m7",
                key: "12",
                notes: &[37, 49, 52, 56, 61, 64],
            },
        ],
    },
    ChordGenreBank {
        id: "latin_bossa",
        name: "LATIN BOSSA",
        chords: &[
            ChordPadDef {
                name: "Dm7(9)",
                key: "1",
                notes: &[38, 50, 57, 60, 64, 65],
            },
            ChordPadDef {
                name: "G7(13)",
                key: "2",
                notes: &[43, 50, 53, 57, 62, 65],
            },
            ChordPadDef {
                name: "Cmaj7(9)",
                key: "3",
                notes: &[36, 48, 55, 59, 62, 64, 67],
            },
            ChordPadDef {
                name: "C#dim7",
                key: "4",
                notes: &[37, 49, 55, 58, 61, 64],
            },
            ChordPadDef {
                name: "Dm9",
                key: "5",
                notes: &[50, 57, 60, 64, 69, 72],
            },
            ChordPadDef {
                name: "G7(b9)",
                key: "6",
                notes: &[43, 49, 53, 59, 62, 65],
            },
            ChordPadDef {
                name: "Em7(b5)",
                key: "7",
                notes: &[40, 46, 52, 55, 58, 62],
            },
            ChordPadDef {
                name: "A7(b13)",
                key: "8",
                notes: &[45, 52, 55, 61, 65, 69],
            },
            ChordPadDef {
                name: "Am7(9)",
                key: "9",
                notes: &[45, 52, 57, 60, 64, 67],
            },
            ChordPadDef {
                name: "Dm7(b5)",
                key: "10",
                notes: &[38, 50, 53, 56, 60, 65],
            },
            ChordPadDef {
                name: "Gm11",
                key: "11",
                notes: &[43, 50, 53, 57, 62, 65],
            },
            ChordPadDef {
                name: "Bb13",
                key: "12",
                notes: &[46, 53, 57, 58, 62, 65],
            },
        ],
    },
    ChordGenreBank {
        id: "synthwave_retro",
        name: "80s SYNTHWAVE",
        chords: &[
            ChordPadDef {
                name: "Am(add9)",
                key: "1",
                notes: &[45, 52, 57, 60, 64, 71],
            },
            ChordPadDef {
                name: "Fmaj7",
                key: "2",
                notes: &[41, 48, 53, 57, 60, 64],
            },
            ChordPadDef {
                name: "C(add9)",
                key: "3",
                notes: &[36, 48, 55, 60, 62, 64, 67],
            },
            ChordPadDef {
                name: "G(sus4)",
                key: "4",
                notes: &[43, 50, 55, 59, 62, 67],
            },
            ChordPadDef {
                name: "Dm7",
                key: "5",
                notes: &[38, 50, 57, 60, 65, 69],
            },
            ChordPadDef {
                name: "Em7",
                key: "6",
                notes: &[40, 47, 52, 55, 59, 64],
            },
            ChordPadDef {
                name: "Bbmaj7",
                key: "7",
                notes: &[46, 53, 57, 60, 65, 69],
            },
            ChordPadDef {
                name: "E7sus4",
                key: "8",
                notes: &[40, 47, 52, 57, 59, 64],
            },
            ChordPadDef {
                name: "Fmaj7(add11)",
                key: "9",
                notes: &[41, 53, 57, 60, 64, 71],
            },
            ChordPadDef {
                name: "Cmaj7",
                key: "10",
                notes: &[36, 48, 55, 59, 62, 64],
            },
            ChordPadDef {
                name: "G(add9)",
                key: "11",
                notes: &[43, 50, 55, 59, 62, 67],
            },
            ChordPadDef {
                name: "Dsus4",
                key: "12",
                notes: &[38, 50, 55, 57, 62],
            },
        ],
    },
];

const PC_NAMES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];

const TEMPLATES: &[(&[u8], &str)] = &[
    (&[0, 4, 7, 11, 2], "Maj9"),
    (&[0, 4, 7, 10, 2], "9"),
    (&[0, 3, 7, 10, 2], "m9"),
    (&[0, 3, 7, 11], "mMaj7"),
    (&[0, 4, 7, 11], "Maj7"),
    (&[0, 3, 6, 10], "m7b5"),
    (&[0, 3, 6, 9], "Dim7"),
    (&[0, 4, 7, 10], "7"),
    (&[0, 3, 7, 10], "m7"),
    (&[0, 4, 7, 9], "6"),
    (&[0, 3, 7, 9], "m6"),
    (&[0, 4, 7, 2], "Add9"),
    (&[0, 2, 7], "Sus2"),
    (&[0, 5, 7], "Sus4"),
    (&[0, 3, 6], "Dim"),
    (&[0, 4, 8], "Aug"),
    (&[0, 4, 7], "Major"),
    (&[0, 3, 7], "Minor"),
    (&[0, 7], "5th"),
];

pub fn identify_chord(notes: &[u8]) -> Option<String> {
    if notes.is_empty() {
        return None;
    }
    let mut sorted: Vec<u8> = notes.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let bass_pc = sorted[0] % 12;

    let mut pcs: Vec<u8> = sorted.iter().map(|n| n % 12).collect();
    pcs.sort_unstable();
    pcs.dedup();

    if pcs.len() == 1 {
        return Some(PC_NAMES[pcs[0] as usize].to_string());
    }

    let mut roots = Vec::with_capacity(pcs.len());
    roots.push(bass_pc);
    for &pc in &pcs {
        if pc != bass_pc {
            roots.push(pc);
        }
    }

    for root in roots {
        let intervals: Vec<u8> = pcs.iter().map(|&pc| (pc + 12 - root) % 12).collect();
        for &(tpl, label) in TEMPLATES {
            if tpl.iter().all(|iv| intervals.contains(iv)) {
                return Some(format!("{} {}", PC_NAMES[root as usize], label));
            }
        }
    }
    Some(format!("{} Chord", PC_NAMES[bass_pc as usize]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_voicings_and_has_all_11_genres() {
        assert_eq!(CHORD_GENRE_BANKS.len(), 11);
        assert_eq!(CHORD_GENRE_BANKS[0].chords.len(), 24);
        assert_eq!(identify_chord(&[48, 52, 55]).as_deref(), Some("C Major"));
        assert_eq!(identify_chord(&[52, 55, 60]).as_deref(), Some("C Major"));
        assert_eq!(
            identify_chord(&[48, 52, 55, 59, 62]).as_deref(),
            Some("C Maj9")
        );
        assert_eq!(
            identify_chord(&[50, 53, 57, 60, 64]).as_deref(),
            Some("D m9")
        );
    }
}
