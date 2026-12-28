# Changelog

All notable changes to Whipleash are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.4.1] - 2026-12-28

### Changed
- **Studio-Recorded Sample Pack & Sample Riff:** Upgraded the built-in Sample Songs audio (*Cadillac* by Max Impact) and Audio to Tab sample riff (*Desert Storm Blues*) with real studio-recorded public-domain band recordings.
- **Streamlined Home, Library & Audio to Tab Flows:** Collapsed **About Whipleash** on Home by default so your songs and folders appear right away, opened Audio to Tab directly on the file picker with a primary **Choose file** action, kept healthy song rows free of status badges, flattened Library list details, and improved Outdoor Light contrast on the **Mix stems** button.
- **Updated Previews & Documentation:** Refreshed the social link preview, product screenshots, walkthrough animation, and guide documentation for v2.4.1.

### Fixed
- **Score Mix Popover Layering:** Fixed the live score playback cursor and bar highlight so they stay cleanly beneath the open **Mix** popover.
- **Tablet, Mobile Stage & Touch Ergonomics:** Fixed the tablet song workspace sidebar and Dual Split layout, fitted mobile Stage Mode scores cleanly to screen width, and brought tablet and mobile toolbars, Stage controls, and Privacy and Terms links up to reliable finger-sized touch targets.

## [2.4.0] - 2026-12-26

### Added
- **Song Info Template Search & Quick Tab Lookup Bar:** Open **+ -> Search song info template** to look up a song online and pre-fill its title, artist, duration, cover art, optional starter lyrics, and quiet tempo and key estimates before saving, then jump straight to tabs or backing videos from a dismissable bottom lookup bar on the new song page.
- **Desktop Practice Stem Mixer (`Mix stems`):** Split any desktop backing track up to 10 minutes into 6 practice stems (**Vocals**, **Guitar**, **Bass**, **Piano**, **Drums**, **Other**) right inside the Audio card with per-stem level (`0%` to `150%`), mute, solo, instant reset, reload recall, Pop-Out continuity, and uninterrupted read-only playback in Stage Mode.
- **Upgraded Audio to Tab Accuracy, Odd Meters & Optional High Detail:** Added automatic odd-meter detection (`3/4`, `6/8`, `5/4`, `7/8`, `12/8`), cleaner drum and live-room recordings, tighter full-mix instrument transcription across guitar, bass, piano, and vocals, and an optional **High detail** mode on capable desktops with automatic fallback to standard detail when needed.
- **Device Storage Cleanup in Settings:** Added auto-hidden **Transcription tools** and **Practice stems** rows under **Settings -> Device Storage** so you can see how much space local audio tools or split stems use and clear either one in a single click without affecting your songbook or recent drafts.

### Fixed
- **Multi-Measure Rest Playback Cursor:** Fixed the live playback bar and beat cursors so they visibly enter and travel across collapsed multi-measure rests instead of stalling on the bar before the rest.
- **Audio to Tab Trimmer & Two-Voice Tablature Polish:** Defaulted the Audio to Tab trimmer to the full track (capped at 3 minutes on mobile), preserved manual start and end bounds when switching instruments, tone, or recording modes, eliminated rest glyphs overlapping fret numbers in two-voice guitar tablature, and improved Outdoor Light Ready badge contrast and tablet touch targets.

## [2.3.0] - 2026-12-22

### Added
- **8-Instrument Audio to Tab:** Transcribe **6- or 7-string guitar**, **4- or 5-string bass**, **ukulele**, **piano** (with automatic right- and left-hand grand-staff engraving), **drums** (notation and text drum tab), and **vocals** directly on your device with zero uploads, or extract multiple instruments together in one pass from desktop **Full mix** recordings.
- **Record Riff, Recent Drafts, Print & Chord Export:** Record a quick riff straight into **Audio to Tab** from your microphone, revisit recent drafts from the **Recent** drawer without saving to your songbook first, save detected chords straight into a song's **Chord Chart**, print clean black-and-white sheets or save as PDF, and launch **Audio to Tab** directly from the inline button on any song's Audio card.
- **Per-Element Instrument Tagging & Filtering:** Tag any song element with one or more band roles (**Lead Guitar**, **Rhythm Guitar**, **Bass**, **Drums**, **Keys / Piano**, **Vocals**, **Acoustic / Other**), filter a song down to your instrument with an auto-hiding strip and **Hide untagged** option, and carry your active instrument filter automatically from song to song.
- **Desktop Same-Tab Dual Split & Live Tab Preview:** Compare two tracks from the same interactive score side-by-side in 50/50 Dual Split with synchronized lockstep playback and a single shared audio engine, while keeping a live visual tab preview on the main song workspace on wide desktop screens.
- **Per-Song Cloud Sync Control:** Turn **Sync to cloud** off for any individual song (or mark new Audio to Tab saves as **Keep on this device only**) to keep private sketches or large practice files strictly on this device, with a clear choice to either leave an existing cloud copy alone or remove it from the cloud.

### Fixed
- **Multi-Measure Rest Playback & Bar Looping:** Fixed playback cursor progression and click-to-seek across collapsed multi-measure rests in interactive scores, and resolved paused **Set B** clicks on a collapsed rest to the closing bar of that rest span.
- **Instrument-Aware Note Cleanup & Engraving Polish:** Expanded **Clean up notes** with dedicated tools for Piano (right/left hand switching), Drums (kit-piece moves), and Vocals, improved chord recognition and key detection, refined Outdoor Light bar-number contrast and tablet touch targets, and fixed track switching between score-only and fretted previews.

## [2.2.0] - 2026-12-19

### Added
- **Audio to Tab (`whipleash.app/audio-to-tab`):** Turn solo guitar or bass recordings into editable draft tabs directly on your device with zero uploads, or switch to **Full mix** on desktop to extract **Guitar**, **Bass**, or **both in one pass** and compare each **Isolated stem** against the **Original mix** by ear. Works standalone, from the **Tools** menu, or from any song's Audio element menu.
- **Instrument, Tone & Visual/Numeric Trimmer:** Pick 6-string guitar (**Clean / Acoustic** or **Distorted**) or 4-string bass for solo tracks, or toggle **Guitar** and **Bass** together in desktop **Full mix**. Frame any riff on the waveform or with Start and End time fields, mark edges while listening with **Set start** and **Set end**, or try the built-in sample riff.
- **Live Tab Preview, Multi-Track Switcher & Fingerstyle Engraving:** Preview engraved tablature, Tab + Staff, or plain Text Tab with audio-matched hand positions, automatic chord symbols (**Show chords**), two-voice fingerstyle engraving (**Split bass voice**), detected guitar bends and slides, cleaner legato drafts (with optional **Let notes ring**), and instant adjustments for tuning, capo, hand position, note sensitivity, timing grid, tempo, meter, and bar-1 alignment. When both Guitar and Bass are extracted, switch between **Guitar (6)** and **Bass (4)** right from the Preview header with independent controls, isolated audio, and cleanup edits for each track, and check drafts by ear with **Tab**, **Original**, or **Both** playback at `0.5x`, `0.75x`, or `1x`.
- **Focused Note Cleanup:** Fix stray notes and timing inside a dedicated Clean Up sheet with four focused tools (Delete, Move String, Shift Pitch, and per-bar Beat/Length/Grid edits) plus Undo, Redo, and Reset bar.
- **Separated Per-Track Export, Songbook Save & Offline Model Storage:** Download `.gp` or `.txt` (with clear `-guitar` and `-bass` filenames on multi-track drafts), copy plain-text tab, or choose which tracks and formats (**Interactive tab (.gp)** and **Editable text tab**) to save as separate Guitar and Bass elements in a new or existing Whipleash song. Downloaded audio models stay cached offline after first use and can be cleared anytime from the `?` help dialog (**Clear downloaded models**).

## [2.1.0] - 2026-12-13

### Added
- **Library Cover Grid & Folder Organization:** Switch between List and Cover Grid views in the Library, color-code folders, drag folders into your preferred order, and save any song's element stack as a folder default layout.
- **Faster Song & File Import:** Drop multiple audio tracks, PDFs, scores, lyrics, or images onto any folder or song to group them automatically, import PowerTab (`.ptb`) scores alongside Guitar Pro and MusicXML, or open **Add multiple / Import files** to paste song lists, import `.csv` or `.m3u` playlists, scan a desktop folder, or grab charts from the web with the Desktop Browser Clipper.
- **Optional Online Auto-Fill & Share Menu Support:** Look up missing song details, durations, or covers on demand when online, and send files, lyrics, or YouTube links straight into Whipleash from your phone's Share menu.
- **Chromatic Tuner, Standalone Metronome & Voice Memos:** Tune guitar, bass, or vocals anytime from the **Tools** menu (or press `T`), run a standalone metronome while browsing your library, record quick Voice Memos straight into a song, and scrub practice audio on a visual waveform.
- **Gig Setlist Timelines, Tuning Grouping & Print Layouts:** Set a gig start time to see wall-clock start and end times for every song, group songs by tuning within sets (with Undo), choose between **Stage Floor** and **Compact Band** print layouts, and customize plain-text exports with reorderable fields and per-song overrides.
- **More Cloud Sync Options & `/Inbox/` Auto-Import:** Sync with personal Microsoft OneDrive or self-hosted WebDAV (Nextcloud, ownCloud, Synology) and S3/R2 storage alongside Dropbox and Google Drive, auto-import new files dropped into `/Inbox/`, and stream large `.zip` backups straight to disk on desktop browsers.

### Changed
- **Song Reading & Stage Controls:** Added drag-to-resize card height handles on tall song elements, a direct Fullscreen button on desktop cards, automatic default-instrument track selection on multi-track scores, and zoom-calibrated Auto-Scroll pacing.

## [2.0.2] - 2026-12-08

### Added
- **Smart Auto-Scroll:** Added duration-based auto-scroll (`0.5x` to `2.0x`) for Stage Mode, Side Reader, Dual Split, and Fullscreen views. Scroll pace fits your song duration automatically (or uses a steady default pace when no duration is set), stays smooth at slow tempos, and pauses the instant you scroll by touch, wheel, scrollbar, keyboard, or foot pedal.
- **Score Mix & Master Volume:** Added a Mix panel for Guitar Pro and MusicXML scores with saved Master Volume (`0%` to `100%` plus mute) and per-instrument volume (`0%` to `200%` with a `100%` center mark and quick reset), mute, and solo controls across inline, Side Reader, Dual Split, and Fullscreen views.
- **Song Ending Note:** Added an optional Ending Note field alongside Starting Note in song creation, song details, Stage Mode, and print gig sheets, with live semitone transposition and one-click bake support.
- **Home Intro & Update Log:** Added a hideable About Whipleash note on the Home screen (reopenable anytime from the bottom bar) and a collapsed-by-default Update log.

### Fixed
- **iPhone & iPad Silent-Mode Audio:** Score playback and the built-in metronome now play through the media channel even when the hardware silent switch is on, start reliably on the first tap, and recover after phone calls or background interruptions.

## [2.0.1] - 2026-12-07

### Changed
- **Public-Domain Sample Pack:** Replaced placeholder demos with *Wayfaring Stranger* (Traditional, band chords, 112 BPM backing track with Saved Loops, 1-page PDF lead sheet, and rehearsal cues), *Cello Suite No. 1 (Prelude)* (J.S. Bach BWV 1007, 8-bar Drop D score with matching ASCII tab), and *Rehearsal Setlist* (`E Std -> Drop D` tuning alert).
- **Readable Chart & Stage Polish:** Flattened read-only chord charts into unboxed printed sections, toned down Dual Split pane headers, shortened Mobile Stage Sheet labels and screen-awake status text, hid Reset Preview at defaults, and tightened Settings copy for Dark Studio and Outdoor Light legibility.

## [2.0.0] - 2026-12-05

### Added
- **Offline-First Songbook:** Stores folders, songs, setlists, PDFs, scores, images, and audio directly on your device with crash-safe auto-saving so everything stays ready without an internet connection.
- **Modular Song Workspace:** Build songs from 9 element types in any order: ChordPro lyrics, structured chord charts, ASCII tab, interactive Guitar Pro and MusicXML scores, multi-page PDFs (with optional Night Paper invert in Dark Studio), practice audio tracks, YouTube reference links, Markdown notes, and image or file attachments.
- **Live Transpose, Capo & Notation:** Shift lyrics, chord charts, key, and starting note together by semitone, preview capo chord shapes without editing saved charts, and switch between International (`B / Bb`) and European (`H / B`) chord spelling.
- **Interactive Scores & Practice Audio:**
  - Open Guitar Pro and MusicXML charts with fast sheet engraving, on-demand sound playback cached offline after first play, track switching, mute/solo, `Tab | Tab+Std | Std` views, speed control (`50%-125%`), count-in, and bar A-B looping.
  - Play backing tracks with pitch-locked speed presets (`0.5x-1.25x`), Saved A-B Loops with 5-second Undo, lock-screen playback controls, and independent audio routing alongside the metronome.
- **Song Metronome & Tap Tempo:** Built-in metronome (`30-300 BPM`) with meter-aware accents, tap tempo, and a silent visual flash option that runs independently alongside backing tracks or scores.
- **Side Reader, Dual Split & Fullscreen:** Pin any song element to a resizable Side Reader, compare two charts side-by-side in Dual Split, swap panes without interrupting playback, and expand to Fullscreen.
- **Stage Mode, Foot Pedals & Print Gig Sheets:** Read-only Stage Mode with screen-awake support, Bluetooth foot-pedal controls (`PgUp/PgDn`, Left/Right, Up/Down in Page or Song mode), step-by-step `Esc` dismissal, and crisp black-and-white print sheets for songs and setlists.
- **Setlists & `.whipleash.zip` Sharing:** Reorderable setlists with section dividers, tuning-change alerts, total runtime estimates, plain-text export, and drag-and-drop `.whipleash.zip` share bundles for songs, folders, and setlists.
- **Cloud Sync & Local Backups:** Optional direct sync with your personal Dropbox (`/Apps/Whipleash/`) or Google Drive (`/Whipleash/`) account, a 30-item recoverable Bin, and full local `.zip` backup and restore.
- **First-Run Guide & Sample Songs:** Quick start overview, 3-tab Guide & Shortcuts reference (`?` on desktop or Tools on mobile), built-in sample songs with Clear and Restore controls, Dark Studio and Outdoor Light themes, and touch-friendly controls across phones, tablets, and desktops.
