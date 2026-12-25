//! Shared host-layer modules for SoundGig Studio (Windows Tauri, Desktop, and Android FFI).

pub mod licensing;
pub mod sf2_import;
pub mod triton_db;

#[cfg(feature = "desktop-io")]
pub mod audio_io;
#[cfg(feature = "desktop-io")]
pub mod bank_cache;
#[cfg(feature = "desktop-io")]
pub mod media_decode;
#[cfg(feature = "desktop-io")]
pub mod midi_io;
#[cfg(feature = "desktop-io")]
pub mod settings;
