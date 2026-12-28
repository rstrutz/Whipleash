<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/wordmark-light.svg" />
    <img alt="Whipleash" src="docs/brand/wordmark-dark.svg" width="280" />
  </picture>
</p>

<p align="center">
  <strong>Modular songbook for musicians and bands, from demos to gigs. Try now at <a href="https://whipleash.app/">https://whipleash.app/</a>!</strong>
</p>

Whipleash keeps lyrics, chord charts, ASCII tabs, Guitar Pro, PowerTab, and MusicXML scores, PDFs, backing tracks, voice memos, and rehearsal notes together in one place for every song. Everything saves directly on your device so charts, audio loops, tuner, and metronome work without an internet connection at practice or on stage. Connect your own Dropbox, Google Drive, OneDrive, or self-hosted WebDAV / S3 storage whenever you want to sync across phones, tablets, and laptops, or share songs and setlists as `.whipleash.zip` files.

<p align="center">
  <img src="docs/media/demo.gif" alt="Whipleash walkthrough showing Cadillac workspace, Mix stems, song template search, Audio to Tab, Outdoor Light score engraving, Rehearsal Setlist Stage Mode, and Settings" width="840" />
</p>

## Features

- **Modular Song Workspace & Band Roles:** Combine ChordPro lyrics, chord charts, ASCII tabs, Guitar Pro/PowerTab/MusicXML scores, PDFs, audio tracks, voice memos, YouTube links, and notes in any order. Tag parts by band instrument to filter a song to your role, drop or paste files straight in, and save folder defaults.
- **Library Grid, Song Search & Bulk Import:** Browse songs in List or Cover Grid view across color-coded folders, or start a song from title search with cover art, duration, optional lyrics, and quick tab links. Paste song lists, import `.csv` or `.m3u` playlists, scan a desktop folder, or clip web charts in seconds.
- **Transpose, Capo & Notation:** Shift lyrics, chord charts, key, and start/end notes together by semitone and preview capo shapes without altering stored charts. Choose your default score track, adjust text size (`S` to `XL`), and toggle International (`B / Bb`) or European (`H / B`) chord spelling.
- **Practice Audio, Stem Mixer, Scores, Tuner & Metronome:** Slow down backing tracks (`0.5x` to `1.25x`) with pitch lock, waveform scrubbing, saved A-B loops, and desktop 6-stem mixing (**Vocals**, **Guitar**, **Bass**, **Piano**, **Drums**, **Other**). Play multi-track scores with track mixing and bar looping, record Voice Memos, and practice with the built-in Chromatic Tuner and Metronome.
- **Audio to Tab (`whipleash.app/audio-to-tab`):** Turn guitar, bass, ukulele, piano, drum, or vocal recordings into editable draft tabs and scores directly on your device with zero uploads, including multi-instrument **Full mix** extraction on desktop. Trim any riff, clean up notes by ear, audition against the audio, print sheets, or save `.gp`, text tabs, and chord charts straight into your songbook.
- **Side Reader, Dual Split & Auto-Scroll:** Pin any element to a resizable Side Reader, open two elements (or two tracks from the same score in lockstep) in 50/50 Dual Split on wide screens, and resize cards via drag handles. Run zoom-calibrated auto-scroll (`0.25x` to `4.0x`) that yields immediately to touch, wheel, keyboard, or foot-pedal input.
- **Setlists, Stage Mode & Print:** Build gig setlists with set dividers, start-time timelines, song cues, tuning-change alerts, one-tap **Group by tuning**, and a plain-text setlist exporter. Switch to read-only Stage Mode with screen-awake support, Bluetooth pedal paging, Dark Studio or Outdoor Light themes, and clean black-and-white print sheets.
- **Offline Storage, Cloud Sync & Sharing:** Everything lives on your device with a 30-item recoverable Bin, full `.zip` backups, and portable `.whipleash.zip` share bundles for bandmates. Optionally sync with Dropbox, Google Drive, Microsoft OneDrive, or self-hosted WebDAV and S3/R2 storage, with per-song **Local only** controls and `/Inbox/` auto-import.

## Screenshots

| Dark Studio: Song Workspace & Side Reader | Outdoor Light: Drop D Score & Tab |
| :---: | :---: |
| ![Dark Studio Song Workspace and Side Reader](docs/media/desktop-dark-workspace.png) | ![Outdoor Light Drop D Score and Tab](docs/media/desktop-light-score.png) |

| Setlist Stage Mode | Audio to Tab: On-Device Riff Drafting |
| :---: | :---: |
| ![Setlist Stage Mode](docs/media/desktop-setlist-stage.png) | ![Audio to Tab On-Device Riff Drafting](docs/media/desktop-audio-to-tab.png) |

| Mobile: Home, Song Workspace & Setlist |
| :---: |
| ![Mobile Home, Song Workspace, and Setlist](docs/media/mobile-ios-trio.png) |

## Browser Support

| Tier | Platforms & Browsers | Support & Notes |
| --- | --- | --- |
| **Tier 1 (Primary)** | **Chrome / Edge** (Desktop & Android) | Full offline app install (in Settings), offline cache, Web Audio metronome, chromatic tuner, voice memos, score audio, screen-awake support, Bluetooth pedals, desktop local folder scan, direct-to-disk backup streaming, Android Share menu handoff, and print gig sheets. |
| **Tier 1 (Primary)** | **Safari** (macOS, iOS & iPadOS) | Full offline support, touch-parity controls, safe-area insets, silent-mode audio session handling, and no input auto-zoom. On iPhone and iPad, use **Share -> Add to Home Screen** so Safari does not clear local storage after 7 inactive days. |
| **Tier 2 (Supported)** | **Firefox** (Desktop) | Full offline storage, lyrics/chords/tabs/PDFs, score rendering and playback, chromatic tuner, voice memos, multi-page printing, `.zip` backup/restore, and cloud sync. Standard browser windows are required because Private Browsing disables IndexedDB. |

## Self-Hosting & Development

Whipleash compiles to a static `dist/` directory built on `schemaVersion: 2` Dexie IndexedDB storage, a 2-channel `AudioCoordinator` (`media` + `click`), lazy-loaded `@coderline/alphatab` (`Bravura.woff2` for visual engraving and on-demand 1.3 MB `sonivox.sf2` cached offline on first score playback), and lazy-loaded on-device Audio-to-Tab and Practice Stem Mixer inference (same-origin ORT JS glue in `public/transcribe-models/ort/*` synced via `npm run sync:transcribe`, paired with 44 SHA-256-verified `.onnx`/`.wasm` runtime assets in `manifest-v4.json` downloaded on demand from `https://models.whipleash.app`, overridable via `VITE_TRANSCRIBE_MODELS_URL`, and cached offline across OPFS `whipleash-transcribe-opfs-v4` and Cache Storage `whipleash-transcribe-v2`, plus device-local separated practice stems in OPFS `whipleash-song-stems-v1` and recent transcription drafts in `whipleash-transcribe-drafts-v1`). Per-route `COOP`/`COEP` headers are scoped strictly to `/audio-to-tab` and `/audio-to-tab/` in [`public/_headers`](public/_headers) (with `Permissions-Policy: microphone=(self), camera=()` and mirrored isolation in `src/sw.ts` for offline reloads) so core songbook routes keep YouTube embeds and OAuth popups intact. Static routing for Cloudflare Pages is preconfigured in [`public/_redirects`](public/_redirects).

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
