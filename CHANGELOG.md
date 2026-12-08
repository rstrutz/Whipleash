# Changelog

All notable changes to Whipleash are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.2] - 2026-12-08

### Added
- **Smart Auto-Scroll:** Added duration-estimated auto-scroll (`0.5x` to `2.0x`) for Stage Mode, Side Reader, Dual Split, and Fullscreen views. Scroll speed fits your song's duration automatically (with a steady default pace when no duration is set), smooths slow tempos with sub-pixel pacing, and pauses the instant you scroll by hand, wheel, scrollbar, keyboard, or foot pedal.
- **Score Mix & Master Volume:** Added a Score Mix panel for Guitar Pro and MusicXML charts with persistent Master Volume (`0%` to `100%` + mute) and per-instrument volume (`0%` to `200%` with a `100%` center mark and quick reset), mute, and solo controls that carry across inline, Side Reader, Dual Split, and Fullscreen views.
- **Song Ending Note:** Added an optional `Ending Note` field alongside `Starting Note` in song creation, song metadata, Stage Mode, and print gig sheets, with live semitone transposition and one-click bake support.
- **Home Intro & In-App Update Log:** Added a dismissible About Whipleash note on the Home screen (reopenable anytime from the footer) and a collapsed-by-default Update Log parsed straight from `CHANGELOG.md`.

### Fixed
- **iPhone & iPad Silent-Mode Playback:** Score audio and the built-in metronome now play through the iOS media channel even when the hardware mute switch is on, unlock reliably on first tap, and recover cleanly after phone calls or background interruptions.

## [2.0.1] - 2026-12-07

### Changed
- **Public-Domain Sample Pack:** Replaced placeholder demos with *Wayfaring Stranger* (Traditional, band chords, 112 BPM backing loop with Saved Loops, 1-page PDF lead sheet, band cues), *Cello Suite No. 1 (Prelude)* (J.S. Bach BWV 1007, 8-bar Drop D `.mxl` score with idiomatic open-4th-string Bar 4 fingering and matching ASCII tab), and *Rehearsal Setlist* (`E Std -> Drop D` tuning alert).
- **Matte Studio Rack & Printed Music Stand UI Pass:** Flattened read-only chord charts into unboxed printed typography with hairline section dividers, neutralized Dual Split pane badges and `Dock` controls, trimmed decorative leading button icons on the song workspace and Pop-Out headers, refined Mobile Stage Sheet labels and screen-awake status copy, hid `Reset Preview` at defaults, tightened Settings copy, and verified Outdoor Light WCAG AA contrast.
- **Documentation & Media Refresh:** Rewrote repository documentation and HTML metadata in plain musical language, rebuilt matte `public/og-banner.png`, and recaptured all desktop and mobile screenshots and `docs/media/demo.gif` from the `v2.0.1` preview build.

## [2.0.0] - 2026-12-05

### Added
- **V2 Native Offline-First Core (`schemaVersion: 2`):** Dexie IndexedDB schema for Folders, Songs, Setlists, `MediaMeta`, immutable content-addressed `MediaBlobRecord`, and `SyncKV` with `sessionStorage` WAL crash recovery and multi-tab lifecycle banners.
- **Modular Song Workspace:** 9 typed song elements (ChordPro Lyrics, structured Chord Charts, ASCII Tab, Interactive Scores for `.gp`/`.gp3`-`.gp5`/`.gpx`/`.mxl`/`.musicxml`, PDFs with Dark Studio Night Paper mode and virtualized page rendering, Audio Practice Decks, privacy-enhanced YouTube `youtube-nocookie.com` references, Markdown Notes, and File/Image attachments with lightbox zoom) plus lossless `UnknownSongBlock` preservation.
- **Live Transposition & Musical Notation:** Song-level semitone transposition synced across ChordPro Lyrics, Chord Charts, Key, and Starting Note; Capo offset readout; International (`B / Bb`) and European (`H / B`) notation preferences.
- **Interactive Score & Practice Audio Engine:**
  - Two-stage lazy-loaded `@coderline/alphatab` engine (Stage 1 visual engraving with `Bravura.woff2`, Stage 2 on-demand `sonivox.sf2` soundbank cached offline), track selector/mute/solo, `Tab | Tab+Std | Std` filter, speed control (`50%-125%`), count-in, and bar A-B looping.
  - Persistent song-level Audio Pool with pitch-locked speed presets (`0.5x-1.25x`), Saved A-B Loops with 5-second Undo, Media Session lock-screen controls, and a 2-channel `AudioCoordinator` (`media` + `click`).
- **Song Metronome & Tap Tempo:** Sample-accurate Web Audio lookahead metronome (`30-300 BPM`, meter-aware accents, tap tempo, silent visual flash option) running independently on the `click` audio channel.
- **Single-Instance Universal Pop-Out & Dual Split Reader:** Pin any element to a resizable Side Reader, open Dual Split panes side-by-side, swap panes via pure CSS order (zero unmount/remount or audio interruption), and expand to Fullscreen.
- **Stage Mode, Bluetooth Foot Pedals & Print Gig Sheets:** Read-only Stage Mode with screen-awake support, 3 hardware Bluetooth pedal profiles (`PgUp/PgDn`, Left/Right, Up/Down) in Scroll Page or Prev/Next Song mode, exact 7-layer `Esc` unwind stack, and crisp B&W `@media print` gig sheets for songs and setlists.
- **Setlist Intelligence & `.whipleash.zip` Sharing:** Reorderable setlists with section dividers, tuning-change alerts, total runtime estimation, plain-text export, and drag-and-drop `.whipleash.zip` share bundles for songs, folders, and setlists.
- **Cloud Sync & Local Backups:** Direct browser-to-cloud 3-way sync with Dropbox (PKCE App Folder `/Apps/Whipleash/`) and Google Drive (restricted `drive.file` scope `/Whipleash/`), 30-item recoverable Bin with two-state `purgedAt` tombstones, and dual-mode local `.zip` backup and restore.
- **Onboarding & Sample Pack:** 1-screen `WelcomeModal` (suppressed on zero-Dexie `/privacy` and `/terms`), 3-tab Guide & Shortcuts modal (`?` / Mobile Tools sheet), `<= 250 KB` zero-precache initial sample pack, offline sample-media fallback, and Clear/Restore sample controls.
- **Two-Palette Accessible Design System & Cross-Platform Hardening:** Dark Studio and Outdoor Light themes (`>= 4.5:1` WCAG AA contrast), LED-free static brand assets and dedicated maskable icon, iPadOS `pointer: coarse` touch parity, sync-safe update toast, and optional Settings-only Android Install App button.
