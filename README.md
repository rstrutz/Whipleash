<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/wordmark-light.svg" />
    <img alt="Whipleash" src="docs/brand/wordmark-dark.svg" width="280" />
  </picture>
</p>

<p align="center">
  <strong>Modular songbook for musicians and bands, from demos to gigs. Try now at https://whipleash.app/!</strong>
</p>

Whipleash keeps lyrics, chord charts, ASCII tabs, Guitar Pro, PowerTab, and MusicXML scores, PDFs, backing tracks, voice memos, and rehearsal notes together in one place for every song. Everything saves directly on your device so charts, audio loops, tuner, and metronome work without an internet connection at practice or on stage. Connect your own Dropbox, Google Drive, OneDrive, or self-hosted WebDAV / S3 storage whenever you want to sync across phones, tablets, and laptops, or share songs and setlists as `.whipleash.zip` files.

<p align="center">
  <img src="docs/media/demo.gif" alt="Whipleash walkthrough showing sample songs, transposition, Side Reader, Outdoor Light score engraving, setlists, and settings" width="840" />
</p>

## Features

- **Modular Song Workspace & Smart Intake:** Build each song from typed elements in any order: ChordPro lyrics with inline chords, structured chord charts with a touch-friendly chromatic pad, monospace ASCII tabs, Guitar Pro (`.gp`, `.gp3` to `.gp5`, `.gpx`), PowerTab (`.ptb`), and MusicXML (`.mxl`, `.musicxml`) scores, multi-page PDFs (with optional Night Paper invert in Dark Studio), practice audio tracks, Voice Memos, Markdown notes, YouTube reference links, and image or file attachments. Drop files directly onto folders or songs to group them automatically, paste charts with automatic cleanup, and save any song layout as a folder default.
- **Library Cover Grid, Bulk Import & Quick Capture:** Switch between List and Cover Grid views, color-code and drag-reorder folders, and open **Add multiple / Import files** to paste song lists, import `.csv` or `.m3u` playlists, batch-import files, or scan a desktop folder. Grab web charts with the Desktop Browser Clipper, send files or links from your phone's Share menu, and optionally look up missing song details and covers on demand when online.
- **Transpose, Capo & Notation:** Shift ChordPro lyrics, chord charts, song key, starting note, and ending note together by semitone, preview capo shapes without modifying stored charts, pick your default instrument for multi-track scores, adjust chart text size (`S` to `XL`), and switch between International (`B / Bb`) and European (`H / B`) chord spelling.
- **Practice Audio, Scores, Chromatic Tuner & Metronome:** Slow down backing tracks (`0.5x` to `1.25x`) with pitch lock, waveform scrubbing, and saved A-B loops, record quick Voice Memos directly inside any song, play back Guitar Pro, PowerTab, and MusicXML tracks with Master Volume, per-instrument track mixing (`0%` to `200%`), mute/solo, view filters (`Tab`, `Tab+Std`, `Std`), speed control, and bar looping. Tune guitar, bass, or vocals anytime with the built-in Chromatic Tuner (`T` or **Tools**) and run a song or standalone metronome (`30` to `300` BPM) with tap tempo, meter accents, and iOS silent-mode playback support.
- **Audio to Tab (`whipleash.app/audio-to-tab`):** Turn solo guitar (**Clean / Acoustic** or **Distorted**) or 4-string bass recordings into editable draft tabs directly on your device with zero uploads, or switch to **Full mix** on desktop to extract **Guitar**, **Bass**, or **both in one pass**, switching between tracks in the Preview header with independent controls, cleanup edits, and **Isolated stem** vs. **Original mix** audition. Frame any riff on the visual and numeric trimmer, preview engraved tab, Tab + Staff, or plain text tab with audio-matched hand positions, two-voice fingerstyle engraving (**Split bass voice**), automatic guitar bends and slides, chord symbols (**Show chords**), cleaner legato drafts (with optional **Let notes ring**), and live tuning, capo, sensitivity, tempo, meter, and grid controls, refine notes in the Clean Up sheet, and download separate `.gp`/`.txt` files, copy text tab, or save individual Guitar and Bass elements straight into a new or existing song. Accessible standalone, from the **Tools** menu, or via any song's Audio element menu (**Draft tab from audio**).
- **Side Reader, Dual Split, Card Sizing & Auto-Scroll:** Pin any song element to a resizable Side Reader, open two elements side-by-side in Dual Split, swap panes without interrupting playback, resize tall element cards via bottom drag handles, expand directly to full screen on desktop, and run zoom-calibrated auto-scroll (`0.25x` to `4.0x`) that yields immediately to manual touch, wheel, keyboard, or foot-pedal input.
- **Setlists, Stage Mode & Print:** Organize reorderable setlists with section dividers, gig start times with wall-clock song timelines, per-song cues, tuning-change alerts, one-tap **Group by tuning** within sets (with Undo), and a customizable Plain-Text Setlist Designer with reorderable fields and per-song overrides. Switch to read-only Stage Mode with screen-awake support, smart auto-scroll, Bluetooth foot-pedal paging (`PageUp/PageDown`, Left/Right, Up/Down in Page or Song mode), Dark Studio and Outdoor Light themes, and **Stage Floor** or **Compact Band** black-and-white print sheets.
- **Offline Storage, Cloud Sync & Sharing:** Your library lives on your device with a 30-item recoverable Bin, full `.zip` backup and restore (streaming straight to disk on desktop Chrome/Edge), portable `.whipleash.zip` share bundles for bandmates, optional direct sync with Dropbox, Google Drive, Microsoft OneDrive, or self-hosted WebDAV and S3/R2 storage, and automatic `/Inbox/` folder import.

## Screenshots

| Dark Studio: Song Workspace & Side Reader | Outdoor Light: Drop D Score & Tab |
| :---: | :---: |
| ![Dark Studio Song Workspace and Side Reader](docs/media/desktop-dark-workspace.png) | ![Outdoor Light Drop D Score and Tab](docs/media/desktop-light-score.png) |

| Setlist Stage Mode | Mobile Ergonomics (375px Trio) |
| :---: | :---: |
| ![Setlist Stage Mode](docs/media/desktop-setlist-stage.png) | ![Mobile 375px Trio](docs/media/mobile-ios-trio.png) |

## Browser Support

| Tier | Platforms & Browsers | Support & Notes |
| --- | --- | --- |
| **Tier 1 (Primary)** | **Chrome / Edge** (Desktop & Android) | Full offline app install (in Settings), offline cache, Web Audio metronome, chromatic tuner, voice memos, score audio, screen-awake support, Bluetooth pedals, desktop local folder scan, direct-to-disk backup streaming, Android Share menu handoff, and print gig sheets. |
| **Tier 1 (Primary)** | **Safari** (macOS, iOS & iPadOS) | Full offline support, touch-parity controls, safe-area insets, silent-mode audio session handling, and no input auto-zoom. On iPhone and iPad, use **Share -> Add to Home Screen** so Safari does not clear local storage after 7 inactive days. |
| **Tier 2 (Supported)** | **Firefox** (Desktop) | Full offline storage, lyrics/chords/tabs/PDFs, score rendering and playback, chromatic tuner, voice memos, multi-page printing, `.zip` backup/restore, and cloud sync. Standard browser windows are required because Private Browsing disables IndexedDB. |

## Self-Hosting & Development

Whipleash compiles to a static `dist/` directory built on `schemaVersion: 2` Dexie IndexedDB storage, a 2-channel `AudioCoordinator` (`media` + `click`), lazy-loaded `@coderline/alphatab` (`Bravura.woff2` for visual engraving and on-demand 1.3 MB `sonivox.sf2` cached offline on first score playback), and lazy-loaded on-device Audio-to-Tab inference (same-origin ORT JS glue in `public/transcribe-models/ort/*` synced via `npm run sync:transcribe`, paired with SHA-256-verified `.onnx` weights and `.wasm` runtimes downloaded on demand from `https://models.whipleash.app`, overridable via `VITE_TRANSCRIBE_MODELS_URL`, and cached offline in `whipleash-transcribe-v2`). Per-route `COOP`/`COEP` headers are scoped strictly to `/audio-to-tab` and `/audio-to-tab/` in [`public/_headers`](public/_headers) (and mirrored in `src/sw.ts` for offline reloads) so core songbook routes keep YouTube embeds and OAuth popups intact. Static routing for Cloudflare Pages is preconfigured in [`public/_redirects`](public/_redirects).

### Environment Variables

Copy [`.env.example`](.env.example) to `.env.local` (or configure in Cloudflare Pages):

```bash
VITE_PUBLIC_URL=https://whipleash.app
VITE_DROPBOX_APP_KEY=
VITE_GOOGLE_CLIENT_ID=
VITE_ONEDRIVE_CLIENT_ID=
```

All four variables are public client-side identifiers. Never place client secrets in frontend environment variables. Self-hosters can also enter custom sync keys in-app under **Settings -> Cloud Sync -> Self-hosted / Advanced storage -> App Keys**.

### Cloud Sync Provider Setup

1. **Dropbox (Recommended, PKCE App Folder):** Create a Scoped Access app with App Folder access (`Whipleash` -> `/Apps/Whipleash/`) in the [Dropbox App Console](https://www.dropbox.com/developers/apps). Enable `files.metadata.read`, `files.content.read`, `files.content.write`, and `account_info.read`. Under OAuth 2, allow Public client (PKCE), register redirect URIs (`http://localhost:5173/`, `http://127.0.0.1:4173/`, and your production origin with a trailing slash), and set `VITE_DROPBOX_APP_KEY`. Supports automatic `/Inbox/` file ingestion.
2. **Google Drive (Restricted `drive.file` Scope):** Enable the Google Drive API in [Google Cloud Console](https://console.cloud.google.com/), configure the OAuth Consent Screen with only `https://www.googleapis.com/auth/drive.file` plus your `/privacy` and `/terms` URLs, create a Web Application OAuth Client ID with your JavaScript origins and redirect URIs, and set `VITE_GOOGLE_CLIENT_ID`. Because `drive.file` only exposes files created by Whipleash inside `/Whipleash/`, choose Dropbox, OneDrive, or WebDAV if you want `/Inbox/` auto-import.
3. **Microsoft OneDrive (Optional, Personal PKCE App Folder):** Register a Single-Page Application (Personal Microsoft accounts only) in Microsoft Entra ID with redirect URIs (`http://localhost:5173/`, `http://127.0.0.1:4173/`, and your production origin with a trailing slash), grant `Files.ReadWrite.AppFolder`, `User.Read`, and `offline_access`, and set `VITE_ONEDRIVE_CLIENT_ID`. When unset, OneDrive stays gracefully hidden in Settings unless configured under **App Keys**. Supports automatic `/Inbox/` file ingestion.
4. **Self-Hosted WebDAV & S3 / Cloudflare R2:** Configured directly in-app under **Settings -> Cloud Sync -> Self-hosted / Advanced storage** (credentials stay device-local and clear on disconnect).
   - **WebDAV (Nextcloud, ownCloud, Synology):** Enable browser CORS for your app origin allowing `OPTIONS, PROPFIND, MKCOL, GET, PUT, DELETE, MOVE` and `Authorization, Content-Type, Depth, If-Match, Destination, Overwrite` headers, exposing `ETag`. Supports `/Inbox/` auto-import.
   - **S3 / Cloudflare R2 / MinIO (AWS SigV4):** Configure a bucket CORS rule for your app origin allowing `GET, PUT, POST, DELETE, HEAD` and exposing the `ETag` response header (required for multipart uploads).

### Cloudflare Pages Build Settings

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Node version:** `22` (`NODE_VERSION=22`)

### Local Development & Verification

```bash
# Install dependencies (syncs public/alphatab/* and public/transcribe-models/* automatically)
npm ci

# Start local dev server
npm run dev

# Full verification gate (lint, typecheck, vitest, build, precache & asset budgets, guardrails)
npm run verify

# Playwright smoke tests (Chromium + Firefox at 1440x900 & 375x812)
npx playwright install chromium firefox
npm run test:e2e
```

Project documentation: [CHANGELOG.md](CHANGELOG.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [docs/DEMO_ASSETS.md](docs/DEMO_ASSETS.md) · [docs/QA_CHECKLIST.md](docs/QA_CHECKLIST.md)

## License

Whipleash is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE). Third-party software, font, and externally hosted model notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
