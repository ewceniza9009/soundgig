# SoundGig Studio — Security & Dependency Hygiene Policy

## Dependency Update Policy

1. **Pinned Lockfiles**: Both `Cargo.lock` and `studio/package-lock.json` are tracked in Git. All local and CI builds use `--locked` (`cargo build --locked`, `cargo test --locked`, `npm ci`).
2. **Targeted Updates**: Avoid broad lockfile churn. Update individual Rust crates with `cargo update -p <crate>` and inspect lockfile diffs in pull requests.
3. **Automated Monitoring**: `.github/dependabot.yml` checks Cargo (`/`), npm (`/studio`), Gradle (`/android`), and GitHub Actions weekly.
4. **Vulnerability Gate**: CI runs `npm audit --audit-level=high` and `rustsec/audit-check@v2` (`cargo audit`). Zero known high or critical advisories are permitted at release time.

## Secret & Signing-Key Hygiene

- `.gitignore` excludes `*.jks`, `*.keystore`, `*.p12`, `*.pem`, `*.key`, and the entire `untracked/` directory (including any operator-only signing/issuer tools).
- Private signing keys and operator keystores must never enter Git history, release bundles, or CI logs.
- CI verifies on every push/PR that `Cargo.lock` is tracked and that no key/keystore files or private key blocks exist in the Git index.

## WebView & Native Security Controls

- **Tauri Bridge (S-1)**: `withGlobalTauri` is `false`. All native IPC calls route through `rustBridge._invoke` with an explicit `ALLOWED_NATIVE_COMMANDS` allow-list.
- **Content Security Policy (S-1)**: `blob:` is disallowed in `script-src` and `connect-src` and retained strictly in `media-src` and `img-src` for local `MediaPlayerEngine` playback.
- **XSS Prevention (S-2)**: All dynamic values interpolated into HTML/attributes use `escapeHtml` / `escapeAttr` or DOM `textContent`, enforced by `studio/tests/security-csp-xss.test.js`.
- **Media File Grants (S-4)**: `read_media` enforces per-file picker grants with canonical path comparison, symlink/traversal rejection, and automatic revocation on delete, rename, playlist removal, audio device switch, or bank switch.
