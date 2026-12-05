<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/wordmark-light.svg" />
    <img alt="Whipleash" src="docs/brand/wordmark-dark.svg" width="280" />
  </picture>
</p>

<p align="center">
  <strong>Offline-first songbook, interactive score reader, audio A–B loop trainer, and stage setlist manager for musicians.</strong><br />
  Zero backend servers · Zero accounts · Optional Bring-Your-Own-Cloud sync (Dropbox &amp; Google Drive)
</p>

<p align="center">
  <a href="https://github.com/rstrutz/whipleash/actions/workflows/ci.yml">
    <img src="https://github.com/rstrutz/whipleash/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-AGPL--3.0--only-F59E0B" alt="License: AGPL-3.0-only" />
  </a>
  <a href="CHANGELOG.md">
    <img src="https://img.shields.io/badge/version-2.0.0-16161B" alt="Version 2.0.0" />
  </a>
</p>

---

<p align="center">
  <img src="docs/media/demo.gif" alt="Whipleash V2.0 walkthrough showing demo songs, transposition, Pop-Out reader, Outdoor Light theme, Stage Mode, and alphaTab scores" width="840" />
</p>

## What Ships in Whipleash V2.0

- **Modular Song Studio (`schemaVersion: 2`):** Combine ChordPro **Lyrics**, structured **Chord Charts**, **ASCII Tabs**, interactive **Guitar Pro / MusicXML Scores** (`.gp`, `.gp3`–`.gp5`, `.gpx`, `.mxl`, `.musicxml`), **PDFs** (virtualized rendering + Dark Studio **Night Paper** mode), **Audio Tracks**, privacy-enhanced **YouTube** (`youtube-nocookie.com`) references, Markdown **Notes**, and **File/Image** attachments in any order.
- **Live Transposition & Musical Preferences:** Transpose ChordPro lyrics, structured chord charts, Key, and Starting Note in lockstep; view Capo offsets; switch between International (`B / Bb`) and European (`H / B`) notation without mutating canonical sync data.
- **Interactive Score & Practice Audio Studio:**
  - Two-stage lazy-loaded **alphaTab** engine (visual engraving with `Bravura.woff2` first; on-demand ~1.3 MB `sonivox.sf2` MIDI Soundbank cached offline on first play), track switcher/mute/solo, `Tab | Tab+Std | Std` filter, `50%–125%` speed, count-in, and bar A–B looping.
  - Persistent **Practice Audio Deck** with pitch-locked speed (`0.5×–1.25×`), scrubbable A–B loop tray, 1-tap **Saved Loops** (with 5-second Undo), lock-screen Media Session controls, and a 2-channel `AudioCoordinator` (`media` + `click`).
  - Built-in **Song Metronome** (`30–300 BPM`, meter-aware accents, tap tempo, silent visual flash).
- **Single-Instance Universal Pop-Out & Dual Split:** Pin any song element to a resizable Side Reader, compare two elements side-by-side in Dual Split, swap panes with zero unmount/audio glitch, or go Fullscreen — all governed by an exact 7-layer `Esc` unwind stack.
- **Setlists, Stage Mode, Bluetooth Pedals & Print Gig Sheets:** Reorderable setlists with dividers, tuning-change alerts, and runtime estimates; read-only **Stage Mode** with Screen Wake Lock and 3 hardware Bluetooth foot-pedal profiles (`PgUp/PgDn`, `←/→`, `↑/↓`) in Scroll Page or Prev/Next Song mode; crisp B&W `@media print` gig sheets.
- **Offline-First Storage & Bring-Your-Own-Cloud (BYOC) Sync:** Stored locally in IndexedDB with a 30-item recoverable Bin, portable `.whipleash.zip` share bundles, full `.zip` backup/restore, and optional direct browser sync to **Dropbox** (PKCE App Folder `/Apps/Whipleash/`, recommended) or **Google Drive** (restricted `drive.file` scope `/Whipleash/`).
- **Two-Palette Sunlight-Grade Themes:** Instant flip between **Dark Studio** (stages & practice rooms) and **Outdoor High-Contrast Light** (direct sunlight, WCAG AA `>= 4.5:1`).

---

## Screenshots

| Dark Studio — Song Workspace & Side Reader | Interactive Drop D Score (alphaTab) |
| :---: | :---: |
| ![Desktop Song Studio](docs/media/desktop-song-studio.png) | ![Desktop Score Split](docs/media/desktop-score-split.png) |

| Outdoor High-Contrast Light — Stage Mode | Mobile Ergonomics (`375px` 3-Up) |
| :---: | :---: |
| ![Outdoor Light Stage Mode](docs/media/outdoor-light-stage.png) | ![Mobile 3-Up Composite](docs/media/mobile-3up-ios.png) |

---

## Browser & Platform Support Matrix

| Tier | Platforms & Browsers | Support & Notes |
| --- | --- | --- |
| **Tier 1 (Primary)** | **Chrome / Edge** (Desktop & Android) | Full PWA install (`beforeinstallprompt` in Settings), offline Service Worker, Web Audio metronome & alphaTab MIDI, Wake Lock, Bluetooth pedals, print gig sheets. |
| **Tier 1 (Primary)** | **Safari** (macOS, iOS & iPadOS) | Full offline PWA, touch-parity controls (`pointer: coarse`), safe-area insets, no auto-zoom. **iOS/iPadOS note:** Add to Home Screen (**Share → Add to Home Screen**) to prevent Safari's 7-day inactive-tab storage eviction. |
| **Tier 2 (Supported)** | **Firefox** (Desktop) | Full IndexedDB, lyrics/chords/tabs/PDFs, alphaTab visual & audio, multi-page `@media print`, `.zip` backup/restore, and Dropbox/Google Drive sync. Standard browser window required (Firefox Private Browsing blocks IndexedDB; Whipleash displays a calm recovery screen). |

---

## Self-Hosting & Cloud Sync Setup

Whipleash builds to a 100% static `dist/` directory ready for **Cloudflare Pages** (with [`public/_redirects`](public/_redirects) and [`public/_headers`](public/_headers) preconfigured) or any static HTTPS host.

### 1. Environment Variables (`.env.local` or Cloudflare Pages)

Copy [`.env.example`](.env.example) to `.env.local`:

```bash
VITE_PUBLIC_URL=https://whipleash.app
VITE_DROPBOX_APP_KEY=
VITE_GOOGLE_CLIENT_ID=
```

All variables are public client-side identifiers — **never put client secrets in frontend env vars**. Self-hosters can also configure custom OAuth keys directly in-app under **Settings → Cloud Sync → Advanced / Self-Hosting**.

### 2. Dropbox Setup (Recommended — PKCE App Folder)

1. Open the [Dropbox App Console](https://www.dropbox.com/developers/apps) and create a **Scoped access** app with **App folder** access (folder name `Whipleash` → `/Apps/Whipleash/`).
2. Under **Permissions**, enable:
   - `files.metadata.read`
   - `files.content.read`
   - `files.content.write`
   - `account_info.read`
3. Under **Settings → OAuth 2**:
   - Allow **Public client** (PKCE — no client secret used).
   - Add **Redirect URIs** for your origins:
     - Development: `http://localhost:5173/` and `http://127.0.0.1:4173/`
     - Production: `https://whipleash.app/` (or your self-hosted origin with trailing slash)
4. Copy the **App key** into `VITE_DROPBOX_APP_KEY`.

### 3. Google Drive Setup (Secondary — Restricted `drive.file` Scope)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and enable the **Google Drive API**.
2. Configure the **OAuth Consent Screen** with only the non-sensitive `https://www.googleapis.com/auth/drive.file` scope (and your `/privacy` & `/terms` URLs).
3. Create an **OAuth 2.0 Client ID** of type **Web application**:
   - Add **Authorized JavaScript origins** (`http://localhost:5173`, `https://whipleash.app`).
   - Add **Authorized redirect URIs** (`http://localhost:5173/`, `https://whipleash.app/`) for iOS standalone PWA redirect fallback.
4. Copy the **Client ID** into `VITE_GOOGLE_CLIENT_ID`.

> **Google Drive `drive.file` note:** Whipleash can only read/write files inside `/Whipleash/` that Whipleash itself created. Files manually dropped into Google Drive's web UI are invisible to the app; choose **Dropbox** if you want manual cloud folder drops.

### 4. Deploy to Cloudflare Pages

- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Node version:** `22` (`NODE_VERSION=22`)
- Set `VITE_PUBLIC_URL`, `VITE_DROPBOX_APP_KEY`, and `VITE_GOOGLE_CLIENT_ID` in Cloudflare Pages Environment Variables (separately for Production vs. Preview if using separate OAuth apps).

---

## Local Development & Verification

```bash
# Install dependencies (automatically syncs public/alphatab/*)
npm ci

# Start local dev server
npm run dev

# Full CI verification gate (lint, typecheck, vitest, build, precache & asset budgets, guardrails)
npm run verify

# On-demand Playwright smoke tests (Chromium + Firefox at 1440x900 & 375x812)
npx playwright install chromium firefox
npm run test:e2e
```

---

## Governance & License

- **License:** [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE)
- **Third-Party Notices:** [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- **Demo Assets & Budgets:** [docs/DEMO_ASSETS.md](docs/DEMO_ASSETS.md)
- **Pre-Release QA Checklist:** [docs/QA_CHECKLIST.md](docs/QA_CHECKLIST.md)
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md) · **Security:** [SECURITY.md](SECURITY.md) · **Code of Conduct:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
