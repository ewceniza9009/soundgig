# SoundGig Protocol Buffers contracts

This directory contains versioned Protocol Buffers (`proto3`) schemas for SoundGig data that needs to cross language or process boundaries.

## What Protocol Buffers are

Protocol Buffers, or protobuf, is Google's language-neutral serialization format. You write the structure once in a `.proto` file, then generate typed code for Rust, Kotlin, TypeScript, or other languages. Compared with ad-hoc JSON, protobuf is compact, fast, and explicit: every field has a fixed numeric tag, so older and newer builds can exchange messages safely.

## Current schema

[`soundgig/v1/soundgig.proto`](soundgig/v1/soundgig.proto) defines:

- `License` and `Entitlement` — the offline Ed25519 license payload and the native-resolved feature set.
- `EngineSnapshot` — patch layers, FX, performance state, arpeggiator, looper, media deck, split zones, recorder, and the monotonic native clock anchor.
- `MidiEvent` — timestamped MIDI wire events.
- `TelemetrySnapshot` — native audio/RT telemetry.

## Compatibility rule

Inside `v1`, only add new fields with new tag numbers. Never change an existing field's number or type. Breaking changes belong in a new package directory such as `soundgig/v2/`.

## Status

This is a schema-only contract. It adds no runtime dependency, does not change app behavior, and is not yet wired into the Tauri/JNI bridges. It establishes a stable interchange format for future native/UI work.
