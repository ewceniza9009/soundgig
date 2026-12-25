# Legal Notices, Asset Boundaries & Trademark Disclaimer

This file explains what is and is not covered by the repository [LICENSE](LICENSE).

## 1. What the LICENSE Covers

The [LICENSE](LICENSE) covers the original source code, documentation and UI/code assets in this repository. It does **not** grant any rights to:

- third-party audio samples, SoundFonts or soundbanks;
- third-party musical compositions, including those represented as note data;
- third-party software dependencies or trademarks.

## 2. Repository Contents

The repository contains source code, build scripts, documentation, synthetic CI test fixtures, demo song note data and a small browser-fallback sample set. Binary `.sgig` soundbanks are not committed to it.

## 3. Audio Asset Status

| Asset | Source and terms | Public distribution |
| :--- | :--- | :--- |
| Virtual Analog and procedural engines | Synthesized in real time by SoundGig Studio's own Rust/JS DSP code | Covered by the LICENSE |
| Synthetic CI fixtures (`assets/manifest.json`) | Programmatically generated test tones | For build and test verification only |
| Browser-fallback set (`studio/public/samples/synthesizer_you/`, 23 FLAC files) | **Provenance not yet verified** | Not cleared |
| Mighty Wurlitzer 216 stops (`wurlitzer_*`) | Packed from John R. Tay's MidiTzer 216 SoundFont, Copyright 2005 John R. Tay, non-commercial use only | Excluded from commercial distribution |
| All other sample banks | **Not yet recorded** | Not cleared |

## 4. Demo Songs

The files in `studio/src/audio/demo-songs/` contain note data based on third-party songs. Rights in those compositions belong to their respective owners. No permission to use or redistribute them is recorded here, and the LICENSE grants none.

## 5. Release Policy

Before an asset is included in a public release, its source, author and redistribution terms must be verified and recorded in this file. Assets that are not cleared must be left out of public release packages.

## 6. Trademarks

SoundGig Studio is an independent project by **Erwin Wilson Ceniza**. Product names, hardware models, instrument brands, artist names and song titles are the property of their respective owners and are used for description and reference. No affiliation, sponsorship or endorsement is implied.

## 7. Open-Source Dependencies

Dependencies are declared in:

- **Rust:** `Cargo.toml` and `Cargo.lock` (including Tauri v2 and audio/DSP crates)
- **Studio frontend:** `studio/package.json` and `studio/package-lock.json` (including Vite and Vitest)
- **Android:** `android/app/build.gradle.kts` (including Google Oboe and AndroidX/Jetpack)

Each dependency remains governed by its own license.
