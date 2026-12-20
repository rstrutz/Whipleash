# Third-Party Notices

Whipleash is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)** and bundles or depends on the following open-source software, fonts, audio assets, and externally hosted on-device transcription models. All trademarks and copyrights remain the property of their respective owners.

---

## Bundled Music, Audio & Document Assets

### 1. alphaTab (`@coderline/alphatab`)
- **Purpose:** Guitar Pro (`.gp`, `.gp3`-`.gp5`, `.gpx`), PowerTab (`.ptb`), and MusicXML (`.mxl`, `.musicxml`) score rendering and MIDI playback engine (`public/alphatab/alphaTab.*.mjs`).
- **Copyright:** Copyright © Daniel Kuschny and alphaTab contributors.
- **License:** Mozilla Public License 2.0 (**MPL-2.0**)
- **Source:** https://github.com/CoderLine/alphaTab
- **MPL-2.0 Notice:** Unmodified alphaTab runtime files are distributed directly from the upstream `@coderline/alphatab` package via `scripts/sync-alphatab-assets.mjs`.

### 2. Sonivox SoundFont (`public/alphatab/soundfont/sonivox.sf2`)
- **Purpose:** On-demand General MIDI SoundFont (~1.3 MB) loaded on first score playback tap and cached in CacheStorage (`whipleash-soundfont-v1`).
- **Copyright:** Copyright © 2004-2006 Sonic Network Inc.
- **License:** Apache License, Version 2.0 (**Apache-2.0**)
- **Bundled License File:** `public/alphatab/soundfont/LICENSE`

### 3. Bravura Music Engraving Font (`public/alphatab/font/Bravura.woff2`)
- **Purpose:** Standard Music Font Layout (SMuFL) music engraving glyphs used by alphaTab.
- **Copyright:** Copyright © 2013-2024 Steinberg Media Technologies GmbH.
- **License:** SIL Open Font License 1.1 (**OFL-1.1**)
- **Source:** https://github.com/steinbergmedia/bravura

### 4. PDF.js (`pdfjs-dist`)
- **Purpose:** Client-side PDF sheet music rendering and lazy-cached PDF web worker.
- **Copyright:** Copyright © Mozilla and contributors.
- **License:** Apache License, Version 2.0 (**Apache-2.0**)
- **Source:** https://github.com/mozilla/pdf.js

### 5. ONNX Runtime Web JS Glue (`onnxruntime-web@1.31.1`, `public/transcribe-models/ort/*`)
- **Purpose:** Four same-origin JS loader and Emscripten glue files (`ort.wasm.min.mjs`, `ort-wasm-simd-threaded.mjs`, `ort.webgpu.min.mjs`, `ort-wasm-simd-threaded.jsep.mjs`) copied verbatim from upstream `onnxruntime-web@1.31.1` via `scripts/sync-transcribe-assets.mjs` for Audio to Tab worker startup under per-route cross-origin isolation.
- **Copyright:** Copyright © Microsoft Corporation.
- **License:** MIT License (**MIT**)
- **Source:** https://github.com/microsoft/onnxruntime

---

## On-Demand Audio to Tab Runtime Assets (`https://models.whipleash.app`)

Audio to Tab downloads only the runtime and model files required for the active instrument(s), tone, recording mode, and device tier on first use from `https://models.whipleash.app` (15 immutable assets, SHA-256 verified against `manifest.json` v2 and cached locally in browser CacheStorage `whipleash-transcribe-v2`). Zero `.onnx` or `.wasm` files are committed to the Git repository or bundled in the static application build.

### MIT-Licensed Assets (9 R2 Assets)

| Asset Path (`https://models.whipleash.app/...`) | License | Attribution & Source | Purpose |
| --- | --- | --- | --- |
| `ort/1.31.1/ort-wasm-simd-threaded.wasm` | **MIT** | Microsoft Corporation (`onnxruntime-web@1.31.1`, https://github.com/microsoft/onnxruntime) | Multi-threaded WASM SIMD inference runtime |
| `ort/1.31.1/ort-wasm-simd-threaded.jsep.wasm` | **MIT** | Microsoft Corporation (`onnxruntime-web@1.31.1`, https://github.com/microsoft/onnxruntime) | Desktop WebGPU + WASM SIMD JSEP inference runtime |
| `models/v2/guitab-dsp.json` | **MIT** | Daniele Morotti (`DanieleMorotti/guitab`, https://github.com/DanieleMorotti/guitab) | CQT filterbank and chord-bigram DSP constants (73,699 bytes) |
| `models/v2/beat_this_final0_int8.onnx` | **MIT** | Institute of Computational Perception, JKU Linz (`CPJKU/beat_this` via `danmor/guitab`, https://github.com/CPJKU/beat_this, https://huggingface.co/danmor/guitab) | Desktop neural beat and downbeat tracker |
| `models/v2/beat_this_small0_int8.onnx` | **MIT** | Institute of Computational Perception, JKU Linz (`CPJKU/beat_this` via `danmor/guitab`, https://github.com/CPJKU/beat_this, https://huggingface.co/danmor/guitab) | Mobile neural beat and downbeat tracker |
| `models/v2/logmel.onnx` | **MIT** | Institute of Computational Perception, JKU Linz (`CPJKU/beat_this` via `mazun/rekord`, https://github.com/CPJKU/beat_this, https://huggingface.co/mazun/rekord) | Slaney log-mel frontend for Beat This! |
| `models/v2/bs_roformer_sw_6stem_fp16.onnx` | **MIT** (MIT-tagged) | elicwhite / jarredou (`elicwhite/bs-roformer-sw-6stem-onnx` / `jarredou/BS-ROFO-SW-Fixed`, https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx) | Desktop WebGPU primary 6-stem guitar and bass separation model (352.8 MB) |
| `models/v2/htdemucs_6s_fp16.onnx` | **MIT** (MIT repo) | Ryan5453 / Meta Research Demucs (`Ryan5453/unblend` / `facebookresearch/demucs` `htdemucs_6s`, https://huggingface.co/Ryan5453/unblend, https://github.com/facebookresearch/demucs) | Desktop universal fallback 6-stem guitar and bass separation model (55.8 MB) |
| `models/v2/scnet_base_fp16.onnx` | **MIT** | elicwhite / ZFTurbo (`elicwhite/scnet-browser-onnx` / `ZFTurbo/SCNet`, https://huggingface.co/elicwhite/scnet-browser-onnx, https://github.com/ZFTurbo/SCNet) | Desktop full-mix 4-stem bass fast separation model (22.6 MB) |

### CC BY-NC-SA 4.0 Non-Commercial Runtime Model Weights (6 R2 Assets)

> **Non-Commercial Attribution Notice:** The six neural model weight files listed below are licensed under the **Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License (CC BY-NC-SA 4.0)** (https://creativecommons.org/licenses/by-nc-sa/4.0/). They are **NOT** included in the AGPL-3.0-only Whipleash Git repository or static application bundle. They are hosted externally on `https://models.whipleash.app` and downloaded on demand directly by the user's browser into `whipleash-transcribe-v2` strictly for free, non-commercial personal use in Whipleash's Audio to Tab tool. No modifications were made to the upstream ONNX weight files. Anyone hosting or redistributing these weights must preserve attribution, share-alike terms, and the non-commercial restriction.

| Asset Path (`https://models.whipleash.app/...`) | License | Attribution & Source | Purpose |
| --- | --- | --- | --- |
| `models/v2/guitab_e25.onnx` | **CC BY-NC-SA 4.0** | Daniele Morotti (`danmor/guitab`, https://huggingface.co/danmor/guitab) | Desktop clean Standard 6-string guitar tablature model |
| `models/v2/guitab_e24.onnx` | **CC BY-NC-SA 4.0** | Daniele Morotti (`danmor/guitab`, https://huggingface.co/danmor/guitab) | Mobile clean Standard 6-string guitar tablature model |
| `models/v2/chord_model.onnx` | **CC BY-NC-SA 4.0** | Daniele Morotti (`danmor/guitab`, https://huggingface.co/danmor/guitab) | Automatic chord-symbol estimation model |
| `models/v2/okarina_l.onnx` | **CC BY-NC-SA 4.0** | mazun (`mazun/rekord`, https://huggingface.co/mazun/rekord) | Desktop polyphonic note transcription model (bass, distorted guitar, alternate tunings) |
| `models/v2/okarina_m.onnx` | **CC BY-NC-SA 4.0** | mazun (`mazun/rekord`, https://huggingface.co/mazun/rekord) | Mobile polyphonic note transcription model (bass, distorted guitar, alternate tunings) |
| `models/v2/cqt156.onnx` | **CC BY-NC-SA 4.0** | mazun (`mazun/rekord`, https://huggingface.co/mazun/rekord) | CQT frontend for Okarina note transcription |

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
| `onnxruntime-web` | MIT | Lazy-loaded on-device WASM/WebGPU inference runtime for Audio to Tab |
| `@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` | MIT | Accessible drag-and-drop reordering for song elements and setlists |
| `lucide-react` | ISC | Monochrome studio UI icons |
| `tailwindcss` / `@tailwindcss/vite` | MIT | Semantic design-token utility styling |
| `vite` / `@vitejs/plugin-react` | MIT | Production build & dev tooling |
| `vite-plugin-pwa` / Workbox | MIT | Offline service worker, precache hygiene, and prompt-based updates |

---

## Original Demo Pack (`public/demo-assets/*`)

All audio, PDF, MusicXML, and cover image files under `public/demo-assets/` are 100% original synthetic assets generated deterministically by `scripts/generate-demo-assets.mjs` for Whipleash and contain zero copyrighted third-party recordings or transcriptions. See [`docs/DEMO_ASSETS.md`](docs/DEMO_ASSETS.md) for the complete asset ledger.
