# Changelog

All notable changes to Whipleash are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-05

### Added
- **V2 Native Offline-First Core (`schemaVersion: 2`):** Dexie IndexedDB schema for Folders, Songs, Setlists, `MediaMeta`, immutable content-addressed `MediaBlobRecord`, and `SyncKV` with `sessionStorage` WAL crash recovery and multi-tab lifecycle banners.
- **Modular Song Studio:** 9 typed song elements — ChordPro Lyrics, structured Chord Charts, ASCII Tab, Interactive Scores (`.gp`/`.gp3`–`.gp5`/`.gpx`/`.mxl`/`.musicxml`), PDFs (with Dark Studio Night Paper mode & virtualized page rendering), Audio Practice Decks, privacy-enhanced YouTube (`youtube-nocookie.com`) references, Markdown Notes, and general File/Image attachments (with lightbox zoom) — plus lossless `UnknownSongBlock` preservation.
- **Live Transposition & Musical Notation:** Song-level semitone transposition synced across ChordPro Lyrics, Chord Charts, Key, and Starting Note; Capo offset readout; International (`B / Bb`) and European (`H / B`) notation preferences.
- **Interactive Score & Practice Audio Engine:**
  - Two-stage lazy-loaded `@coderline/alphatab` engine (Stage 1 visual engraving with `Bravura.woff2`, Stage 2 on-demand `sonivox.sf2` MIDI Soundbank cached offline), track selector/mute/solo, `Tab | Tab+Std | Std` filter, speed control (`50%–125%`), count-in, and bar A–B looping.
  - Persistent song-level Audio Pool with pitch-locked speed presets (`0.5×–1.25×`), Saved A–B Loops with 5-second Undo, Media Session lock-screen controls, and a 2-channel `AudioCoordinator` (`media` + `click`).
- **Song Metronome & Tap Tempo:** Sample-accurate Web Audio lookahead metronome (`30–300 BPM`, meter-aware accents, tap tempo, silent visual flash option) running independently on the `click` audio channel.
- **Single-Instance Universal Pop-Out & Dual Split Reader:** Pin any element to a resizable Side Reader, open Dual Split panes side-by-side, swap panes via pure CSS order (zero unmount/remount or audio interruption), and expand to Fullscreen.
- **Stage Mode, Bluetooth Foot Pedals & Print Gig Sheets:** Distraction-free read-only Stage Mode with Screen Wake Lock, 3 hardware Bluetooth pedal profiles (`PgUp/PgDn`, `←/→`, `↑/↓`) in Scroll Page or Prev/Next Song mode, exact 7-layer `Esc` unwind stack, and crisp B&W `@media print` gig sheets for songs and setlists.
- **Setlist Intelligence & `.whipleash.zip` Sharing:** Reorderable setlists with section dividers, tuning-change alerts, total runtime estimation, plain-text designer export, and drag-and-drop `.whipleash.zip` share bundles for songs, folders, and setlists.
- **Bring-Your-Own-Cloud (BYOC) Sync & Backups:** Direct browser-to-cloud 3-way sync with **Dropbox** (PKCE App Folder `/Apps/Whipleash/`, recommended) and **Google Drive** (restricted `drive.file` scope `/Whipleash/`), 30-item recoverable Bin with two-state `purgedAt` tombstones, and dual-mode local `.zip` backup & restore.
- **First-60-Seconds Onboarding & Demo Pack:** 1-screen `WelcomeModal` (suppressed on zero-Dexie `/privacy` and `/terms`), 3-tab Guide & Shortcuts modal (`?` / Mobile Tools sheet), `<= 250 KB` zero-precache original Demo Pack (`Demo Repertoire`, *Midnight Static (Demo)*, *Amber Horizon (Demo)*, *Friday Gig (Demo)*), calm offline demo-media fallback, and watertight **Clear Demo Content** / **Restore Demo Songs**.
- **Two-Palette Accessible Design System & Cross-Platform Hardening:** Dark Studio & Outdoor High-Contrast Light themes (`>= 4.5:1` WCAG AA contrast), LED-free static Variant B brand assets & dedicated maskable PWA icon, iPadOS `pointer: coarse` touch parity, sync-safe `PwaUpdateToast`, optional Settings-only Android Install App button, and AGPLv3 OSS governance.
