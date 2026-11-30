## v2.3.3

### Highlights
- Automated GitHub Release publishing (CD) for * tags in Release Windows & Packaging Gate.
- Normalized release asset/checksum naming and added scripts/bump-version.ps1.
- Includes PR #12 audio-path/accessibility/evidence alignment and PR #11 cargo-audit policy fix.

### Assets
- Windows NSIS setup installer (.exe)
- Windows portable full studio (.7z)
- Android ARM64 release APK (.apk)
- SHA256SUMS-v2.3.3.txt

### Notes
- Android APK is signed with the configured release keystore in CI/CD.
- Verify checksums before install. For upgrade from debug-signed older Android builds, uninstall old debug build first if signatures differ.
