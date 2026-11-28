# ADR-002: WebView Bridge Security, Strict CSP, Origin Isolation, and Per-File Media Grants

- **Status:** Accepted
- **Scope:** `crates/soundgig-tauri`, `studio/index.html`, `studio/src/audio/rust-native-bridge.js`, `studio/src/utils/escape-html.js`, `android/app/src/main/java/com/soundgig/app/MainActivity.kt`

---

## Context

SoundGig Studio hosts its workstation interface inside a native WebView (WebView2 via Tauri v2 on Windows; Android `WebView` with `WebViewAssetLoader` on Android). Although the UI loads bundled local assets, it renders dynamic metadata (patch/bank names, MIDI device names, media filenames, demo text, logger entries) and invokes privileged native operations (audio/MIDI control, WAV file creation, local media file reads).

If an attacker achieved XSS via a crafted preset/filename or navigated the WebView to an untrusted origin, permissive WebView settings (`withGlobalTauri: true`, `blob:` in `script-src`, unvalidated native commands, or broad filesystem access) would turn a UI bug into arbitrary local file disclosure or native command abuse.

---

## Decision

1. **Disable Global Tauri & Enforce Frontend Command Allow-List (`S-1`)**
   - `crates/soundgig-tauri/tauri.conf.json` sets `"withGlobalTauri": false`.
   - No file under `studio/src/` may reference `window.__TAURI__`.
   - All native calls pass through `rustBridge._invoke(cmd, args)` (`studio/src/audio/rust-native-bridge.js`), which rejects any command not listed in `ALLOWED_NATIVE_COMMANDS`.

2. **Strict Content Security Policy (`S-1`)**
   - Both `tauri.conf.json` and `studio/index.html` enforce:
     - `default-src 'self'`
     - `script-src 'self'` (no `'unsafe-inline'`, no `'unsafe-eval'`, no `blob:`)
     - `connect-src ipc: http://ipc.localhost 'self'` (no `blob:`, no arbitrary remote origins)
     - `style-src 'self'` (inline `<style>` blocks extracted into external CSS such as `studio/src/css/startup-loader.css`; `style-src-attr 'unsafe-inline'` allowed only for dynamic style attributes)
     - `object-src 'none'`, `base-uri 'none'`
   - `blob:` is retained **strictly** in `media-src` and `img-src` because `MediaPlayerEngine` decodes user-selected backing tracks and cover art via object URLs.

3. **Systematic XSS Neutralization (`S-2`)**
   - All dynamic text and metadata interpolated into HTML templates or attributes must be sanitized with `escapeHtml` / `escapeAttr` (`studio/src/utils/escape-html.js`) or assigned through DOM `textContent` / `createElement`.
   - Static tests guard audited workstation UI modules against reintroducing raw `${...}` interpolations into `innerHTML` or HTML attributes.

4. **Android Origin-Locked `@JavascriptInterface` (`S-3`)**
   - `MainActivity.kt` serves UI assets exclusively through `WebViewAssetLoader` at `https://appassets.androidplatform.net/assets/studio/`.
   - `allowFileAccess = false` and `mixedContentMode = MIXED_CONTENT_NEVER_ALLOW`.
   - `shouldOverrideUrlLoading` blocks navigation outside `TRUSTED_STUDIO_PREFIX`, and `shouldInterceptRequest` returns HTTP `403 Forbidden` for any URL outside `TRUSTED_ASSETS_PREFIX`.
   - The `@JavascriptInterface` (`__SOUNDGIG_ANDROID__`) verifies `trustedOriginActive`, checks `ALLOWED_COMMANDS`, enforces strict string-length caps (`MAX_PATCH_JSON_LEN = 262_144`, `MAX_FX_JSON_LEN = 65_536`, `MAX_INST_NAME_LEN = 128`), and forwards sanitized inputs to `soundgig-ffi` where all floats pass `finite_clamp` / `sanitize_fx`.

5. **Per-File Scoped `MediaGrantRegistry` (`S-4`)**
   - `read_media` never accepts arbitrary user-supplied filesystem paths.
   - `pick_media` grants access strictly to the exact canonicalized regular file selected by the OS file dialog (never its parent directory), capped at `MAX_MEDIA_READ_BYTES = 256 MiB` and `MAX_MEDIA_GRANT_ENTRIES = 2048`.
   - `canonical_key()` checks `std::fs::symlink_metadata()` to reject leaf symlinks before canonicalization.
   - Grants are automatically revoked if the file is deleted, renamed, replaced by a symlink, removed from the playlist (`revoke_media`), or when the active audio device or bank changes (`revoke_all_media`).

---

## Consequences

- **Positive:**
  - Eliminates accidental global IPC exposure, `blob:` script injection, arbitrary file reads, symlink swaps, and unauthorized Android WebView origin access.
  - Maintains full local media playback capability without relaxing `script-src` or `connect-src`.
- **Trade-offs:**
  - Adding any new native IPC command requires explicit registration in both Rust (`generate_handler!`) / Kotlin (`ALLOWED_COMMANDS`) and JS (`ALLOWED_NATIVE_COMMANDS`).
  - Media files moved or renamed externally must be re-selected through the OS picker before `read_media` will serve them again.

---

## Verification

- **CSP, Global Bridge & XSS Suite:** `studio/tests/security-csp-xss.test.js` (`S-1` and `S-2` suites).
- **Per-File Grants & Traversal Suite:** `media_path_validation_rejects_traversal_and_non_media`, `media_grant_is_strictly_per_file_not_directory`, and `media_grant_revokes_on_delete_rename_device_switch_and_symlink_escape` in `crates/soundgig-tauri/src/main.rs`.
- **Related Docs:** [Security Policy](../../SECURITY.md) and [Architecture & Signal Flow](../architecture.md).
