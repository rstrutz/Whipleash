# Third-Party Notices

Whipleash is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)** and bundles or depends on the following open-source software, fonts, and audio assets. All trademarks and copyrights remain the property of their respective owners.

---

## Bundled Music, Audio & Document Assets

### 1. alphaTab (`@coderline/alphatab`)
- **Purpose:** Guitar Pro (`.gp`, `.gp3`–`.gp5`, `.gpx`) and MusicXML (`.mxl`, `.musicxml`) score rendering and MIDI playback engine (`public/alphatab/alphaTab.*.mjs`).
- **Copyright:** Copyright © Daniel Kuschny and alphaTab contributors.
- **License:** Mozilla Public License 2.0 (**MPL-2.0**)
- **Source:** https://github.com/CoderLine/alphaTab
- **MPL-2.0 Notice:** Unmodified alphaTab runtime files are distributed directly from the upstream `@coderline/alphatab` package via `scripts/sync-alphatab-assets.mjs`.

### 2. Sonivox SoundFont (`public/alphatab/soundfont/sonivox.sf2`)
- **Purpose:** On-demand General MIDI SoundFont (~1.3 MB) loaded on first score playback tap and cached in CacheStorage (`whipleash-soundfont-v1`).
- **Copyright:** Copyright © 2004–2006 Sonic Network Inc.
- **License:** Apache License, Version 2.0 (**Apache-2.0**)
- **Bundled License File:** `public/alphatab/soundfont/LICENSE`

### 3. Bravura Music Engraving Font (`public/alphatab/font/Bravura.woff2`)
- **Purpose:** Standard Music Font Layout (SMuFL) music engraving glyphs used by alphaTab.
- **Copyright:** Copyright © 2013–2024 Steinberg Media Technologies GmbH.
- **License:** SIL Open Font License 1.1 (**OFL-1.1**)
- **Source:** https://github.com/steinbergmedia/bravura

### 4. PDF.js (`pdfjs-dist`)
- **Purpose:** Client-side PDF sheet music rendering and lazy-cached PDF web worker.
- **Copyright:** Copyright © Mozilla and contributors.
- **License:** Apache License, Version 2.0 (**Apache-2.0**)
- **Source:** https://github.com/mozilla/pdf.js

---

## Core Open-Source Runtime Dependencies

| Package | License | Purpose |
| --- | --- | --- |
| `react` / `react-dom` | MIT | UI rendering runtime |
| `react-router-dom` | MIT | Client-side routing |
| `dexie` / `dexie-react-hooks` | Apache-2.0 | Local-first IndexedDB persistence & live queries |
| `react-pdf` | MIT | React wrapper for PDF.js |
| `react-markdown` / `remark-gfm` | MIT | Safe Markdown rendering for notes and lyrics |
| `jszip` | MIT / GPL-3.0-or-later | `.zip` backup restore, `.whipleash.zip` bundle import, and `.mxl` parsing |
| `client-zip` | MIT | Lazy-loaded streaming STORE-mode `.zip` and `.whipleash.zip` export |
| `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` | MIT | Accessible drag-and-drop reordering for song elements and setlists |
| `lucide-react` | ISC | Monochrome studio UI icons |
| `tailwindcss` / `@tailwindcss/vite` | MIT | Semantic design-token utility styling |
| `vite` / `@vitejs/plugin-react` | MIT | Production build & dev tooling |
| `vite-plugin-pwa` / Workbox | MIT | Offline service worker, precache hygiene, and prompt-based updates |

---

## Original Demo Pack (`public/demo-assets/*`)

All audio, PDF, MusicXML, and cover image files under `public/demo-assets/` are 100% original synthetic assets generated deterministically by `scripts/generate-demo-assets.mjs` for Whipleash and contain zero copyrighted third-party recordings or transcriptions. See [`docs/DEMO_ASSETS.md`](docs/DEMO_ASSETS.md) for the complete asset ledger.
