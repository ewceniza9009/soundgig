# Legal Notices, Audio Asset Boundaries & Trademark Disclaimer

This file clarifies what is — and is not — covered by the repository [LICENSE](LICENSE).

## 1. Source Code vs. Audio Assets

- **Repository contents:** This Git repository contains **source code, build scripts, documentation, synthetic CI test fixtures, and a small browser-fallback sample set (`studio/public/samples/synthesizer_you/`, 23 FLAC files)**. Binary `.sgig` soundbanks and commercial audio sample libraries are **not** committed to this repository.
- **Separate rights:** The source-code [LICENSE](LICENSE) does **not** grant any license or redistribution rights to third-party audio samples, soundfonts, or soundbanks.
- **Public release policy:** Before any audio bank or sample asset is bundled into a public release, its source, authorship, and redistribution rights (e.g., original self-recordings, synthesized patches, or verified CC0 / redistribution-permitted libraries) must be verified and recorded below. Assets without verified redistribution rights remain strictly local/private and are excluded from public distribution.

## 2. Trademark Disclaimer

SoundGig Studio is an independent solo developer and musician project by **Erwin Wilson Ceniza**.

All product names, hardware synthesizer models, instrument brands, and musical style references appearing in source code, preset/patch labels, or documentation (for example, references to classic 1980s/1990s/2000s workstations, pianos, organs, or drum machines) are used solely for descriptive and tonal reference. All trademarks, registered trademarks, and brand names are the property of their respective owners. No affiliation, sponsorship, or endorsement is implied.

## 3. Third-Party Open-Source Dependencies

SoundGig Studio builds on open-source libraries declared in:

- Rust workspace: `Cargo.toml` / `Cargo.lock` (including Tauri v2 and audio/DSP crates)
- Studio frontend: `studio/package.json` / `studio/package-lock.json` (including Vite and Vitest)
- Android host: `android/app/build.gradle.kts` (including Google Oboe and AndroidX / Jetpack)

Each third-party dependency remains governed by its own respective open-source license.

## 4. Verified Public Audio Asset Attributions

*(Record verified self-recorded, synthesized, or CC0 / redistribution-permitted sample bank attributions here prior to attaching audio banks to any public release.)*

- **Virtual Analog (VA) & Procedural Engines:** Synthesized in real time by SoundGig Studio's own Rust/JS DSP code (covered by [LICENSE](LICENSE)).
- **Synthetic CI Fixtures (`assets/manifest.json`):** Programmatically generated test tones used only for automated build/test verification.
- **Browser-Fallback Sample Set (`studio/public/samples/synthesizer_you/`, 23 FLAC files):** Included in the web frontend public folder for browser-only fallback playback; excluded from the source-code [LICENSE](LICENSE) grant. Provenance and redistribution rights must be verified and recorded here prior to any commercial redistribution.
- **Mighty Wurlitzer 216 Theatre Pipe Organ Stops (`wurlitzer_*`):** Local non-commercial / educational-use-only `.sgig` stops packed from John R. Tay's MidiTzer 216 SoundFont (`Copyright 2005 John R. Tay`, non-commercial use only; excluded from public commercial redistribution).
