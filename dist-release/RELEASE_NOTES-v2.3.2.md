# SoundGig Studio v2.3.2

Maintenance/bugfix release on top of `v2.3.1`. No new instruments, FX, or licensing changes.

## Fixed

- **Demo/arpeggiator isolation** - Starting a demo now disables/stops the arpeggiator, and demo stop/panic clears arpeggiator state. This prevents runaway virtual-keyboard note animation when demo playback is active.
- **Higher usable master output** - Increased Web Audio master bus headroom and adjusted the perceptual master-volume taper so patches are fuller and more audible through real output speakers at normal slider settings, while preserving downstream limiter/soft-clip protection.

## Notes

- Version bumped to `v2.3.2` (`versionCode 23002`) across release sources.
- Android APKs remain signed with the provider release keystore introduced in `v2.3.1`. If you installed the debug-signed `v2.3.0` APK, uninstall it before installing `v2.3.1`/`v2.3.2`.
