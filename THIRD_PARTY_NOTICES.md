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

Audio to Tab downloads only the runtime and model files required for the active instrument(s), tone, recording mode, and device tier on first use from `https://models.whipleash.app` (**44 immutable runtime model entries**, **2,058,432,787 bytes** total across all graphs and `<= 100 MB` external-data shards, SHA-256 verified against `manifest-v4.json` v4 and cached locally in browser OPFS `whipleash-transcribe-opfs-v4` / CacheStorage `whipleash-transcribe-v2`). Zero `.onnx`, `.wasm`, or binary model weight files are committed to the AGPL-3.0-only Whipleash Git repository or bundled in the static application build (`dist/`).

### MIT-Licensed Assets (14 R2 Assets)

| Asset Path (`https://models.whipleash.app/...`) | Size (Bytes) | License | Attribution & Source | Purpose |
| --- | ---: | --- | --- | --- |
| `ort/1.31.1/ort-wasm-simd-threaded.wasm` | 14,848,852 | **MIT** | Microsoft Corporation (`onnxruntime-web@1.31.1`, https://github.com/microsoft/onnxruntime) | Multi-threaded WASM SIMD inference runtime |
| `ort/1.31.1/ort-wasm-simd-threaded.jsep.wasm` | 29,520,971 | **MIT** | Microsoft Corporation (`onnxruntime-web@1.31.1`, https://github.com/microsoft/onnxruntime) | Desktop WebGPU + WASM SIMD JSEP inference runtime |
| `models/v2/guitab-dsp.json` | 73,699 | **MIT** | Daniele Morotti (`DanieleMorotti/guitab`, https://github.com/DanieleMorotti/guitab) | CQT filterbank and chord-bigram DSP constants |
| `models/v2/beat_this_final0_int8.onnx` | 22,065,540 | **MIT** | Institute of Computational Perception, JKU Linz (`CPJKU/beat_this` via `danmor/guitab`, https://github.com/CPJKU/beat_this, https://huggingface.co/danmor/guitab) | Desktop neural beat and downbeat tracker |
| `models/v2/beat_this_small0_int8.onnx` | 3,783,954 | **MIT** | Institute of Computational Perception, JKU Linz (`CPJKU/beat_this` via `danmor/guitab`, https://github.com/CPJKU/beat_this, https://huggingface.co/danmor/guitab) | Mobile neural beat and downbeat tracker |
| `models/v2/logmel.onnx` | 4,467,499 | **MIT** | Institute of Computational Perception, JKU Linz (`CPJKU/beat_this` via `mazun/rekord`, https://github.com/CPJKU/beat_this, https://huggingface.co/mazun/rekord) | Slaney log-mel frontend for Beat This! |
| `models/v2/bs_roformer_sw_6stem_fp16.onnx` | 352,778,874 | **MIT** | elicwhite / jarredou (`elicwhite/bs-roformer-sw-6stem-onnx` / `jarredou/BS-ROFO-SW-Fixed`, https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx) | Desktop WebGPU primary 6-stem separation model (guitar, bass, piano, drums, vocals) |
| `models/v2/htdemucs_6s_fp16.onnx` | 55,845,005 | **MIT** | Ryan5453 / Meta Research Demucs (`Ryan5453/unblend` / `facebookresearch/demucs` `htdemucs_6s`, https://huggingface.co/Ryan5453/unblend, https://github.com/facebookresearch/demucs) | Desktop universal fallback 6-stem separation model |
| `models/v2/scnet_base_fp16.onnx` | 22,608,133 | **MIT** | elicwhite / ZFTurbo (`elicwhite/scnet-browser-onnx` / `ZFTurbo/SCNet`, https://huggingface.co/elicwhite/scnet-browser-onnx, https://github.com/ZFTurbo/SCNet) | Desktop full-mix 4-stem fast separation model (bass, drums, vocals) |
| `models/v4/scnet_xl_fp16.onnx` (+ 2 shards `scnet_xl_fp16.onnx_data.part00..01`) | 109,426,145 | **MIT** | starrytong / ZFTurbo (`starrytong/SCNet` via `ZFTurbo/Music-Source-Separation-Training` v1.0.13 `model_scnet_ep_54_sdr_9.8051.ckpt`, https://github.com/starrytong/SCNet, https://github.com/ZFTurbo/Music-Source-Separation-Training) | Desktop WebGPU transient-faithful full-mix drum separation model |
| `models/v3/chords_lvc.onnx` | 9,449,912 | **MIT** | d0d0d9 / Music X Lab (`d0d0d9/prisjam-models`, ISMIR 2019 5-model averaged ensemble, https://huggingface.co/d0d0d9/prisjam-models) | Large-vocabulary automatic chord recognition model |
| `models/v3/chords_lvc.json` | 9,659 | **MIT** | d0d0d9 / Music X Lab (`d0d0d9/prisjam-models`, https://huggingface.co/d0d0d9/prisjam-models) | Large-vocabulary chord label and head mapping table |
| `models/v3/swift_f0.onnx` | 135,090 | **MIT** | Lars Nieradzik (`lars76/swift-f0` v0.3.0, https://github.com/lars76/swift-f0) | Lightweight neural vocal pitch tracker (mobile and tight-quota fallback) |
| `models/v3/transkun_freq2mels.f32` | 1,876,884 | **MIT** | TuesdayCrowd (`TuesdayCrowd/transkun-onnx`, torchaudio melscale_fbanks 30-8000 Hz, https://huggingface.co/TuesdayCrowd/transkun-onnx) | Mel filterbank matrix for piano transcription frontend |

### CC BY 4.0 Attribution Runtime Model Weights (4 R2 Assets)

> **CC BY 4.0 Attribution Notice:** The four PM2S symbolic piano engraving models below are licensed under the **Creative Commons Attribution 4.0 International License (CC BY 4.0)** (https://creativecommons.org/licenses/by/4.0/). They are hosted externally on `https://models.whipleash.app` (never bundled in Git or `dist/`) and downloaded lazily on demand when transcribing piano.

| Asset Path (`https://models.whipleash.app/...`) | Size (Bytes) | License | Attribution & Source | Purpose |
| --- | ---: | --- | --- | --- |
| `models/v3/pm2s-hand.onnx` | 20,989,208 | **CC BY 4.0** | bulpara / Lele Liu (`bulpara/piano-to-score-onnx` / `cheriell/PM2S` RNNHandPartModel, https://huggingface.co/bulpara/piano-to-score-onnx, https://github.com/cheriell/PM2S) | Piano right-hand / left-hand grand-staff assignment |
| `models/v3/pm2s-timesig.onnx` | 1,354,204 | **CC BY 4.0** | bulpara / Lele Liu (`bulpara/piano-to-score-onnx` / `cheriell/PM2S` CNNTimeSignatureModel, https://huggingface.co/bulpara/piano-to-score-onnx, https://github.com/cheriell/PM2S) | Piano symbolic time-signature estimation |
| `models/v3/pm2s-key.onnx` | 20,999,600 | **CC BY 4.0** | bulpara / Lele Liu (`bulpara/piano-to-score-onnx` / `cheriell/PM2S` RNNKeySignatureModel, https://huggingface.co/bulpara/piano-to-score-onnx, https://github.com/cheriell/PM2S) | Piano symbolic key-signature estimation |
| `models/v3/pm2s-beat.onnx` | 37,802,062 | **CC BY 4.0** | bulpara / Lele Liu (`bulpara/piano-to-score-onnx` / `cheriell/PM2S` RNNJointBeatModel, https://huggingface.co/bulpara/piano-to-score-onnx, https://github.com/cheriell/PM2S) | Piano symbolic beat and downbeat refinement |

### CC BY-NC 4.0 Non-Commercial Runtime Model Weights (9 R2 Assets)

> **Non-Commercial Attribution Notice:** The nine neural model weight files listed below (five LarsNet drum kit sub-stem separation models and four MuScriptor multi-instrument transcription models) are licensed under the **Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)** (https://creativecommons.org/licenses/by-nc/4.0/) (MuScriptor upstream code is MIT-licensed; weights are CC BY-NC 4.0). They are **NOT** included in the AGPL-3.0-only Whipleash Git repository or static application bundle. They are hosted externally on `https://models.whipleash.app` and downloaded on demand directly by the user's browser into `whipleash-transcribe-opfs-v4` strictly for free, non-commercial personal use on capable Desktop WebGPU devices.

| Asset Path (`https://models.whipleash.app/...`) | Size (Bytes) | License | Attribution & Source | Purpose |
| --- | ---: | --- | --- | --- |
| `models/v4/larsnet_kick_fp16.onnx` | 19,679,241 | **CC BY-NC 4.0** | Image and Sound Processing Lab, Politecnico di Milano (`polimi-ispl/larsnet`, https://github.com/polimi-ispl/larsnet, weights via `teamup-tech/LarsNet-weights`) | High-detail kick drum sub-stem separation |
| `models/v4/larsnet_snare_fp16.onnx` | 19,679,241 | **CC BY-NC 4.0** | Image and Sound Processing Lab, Politecnico di Milano (`polimi-ispl/larsnet`, https://github.com/polimi-ispl/larsnet, weights via `teamup-tech/LarsNet-weights`) | High-detail snare drum sub-stem separation |
| `models/v4/larsnet_toms_fp16.onnx` | 19,679,241 | **CC BY-NC 4.0** | Image and Sound Processing Lab, Politecnico di Milano (`polimi-ispl/larsnet`, https://github.com/polimi-ispl/larsnet, weights via `teamup-tech/LarsNet-weights`) | High-detail tom-tom sub-stem separation |
| `models/v4/larsnet_hihat_fp16.onnx` | 19,679,241 | **CC BY-NC 4.0** | Image and Sound Processing Lab, Politecnico di Milano (`polimi-ispl/larsnet`, https://github.com/polimi-ispl/larsnet, weights via `teamup-tech/LarsNet-weights`) | High-detail hi-hat sub-stem separation |
| `models/v4/larsnet_cymbals_fp16.onnx` | 19,679,241 | **CC BY-NC 4.0** | Image and Sound Processing Lab, Politecnico di Milano (`polimi-ispl/larsnet`, https://github.com/polimi-ispl/larsnet, weights via `teamup-tech/LarsNet-weights`) | High-detail crash and ride cymbal sub-stem separation |
| `models/v4/muscriptor_small_cond.onnx` | 8,939,685 | **CC BY-NC 4.0** (MIT code) | Kyutai & Mirelo (`MuScriptor/muscriptor-small`, https://huggingface.co/MuScriptor/muscriptor-small, https://github.com/muscriptor/muscriptor) | Desktop WebGPU full-mix MuScriptor Small mel and class conditioner |
| `models/v4/muscriptor_small_fp16.onnx` (+ 2 shards `muscriptor_small_fp16.onnx_data.part00..01`) | 200,568,210 | **CC BY-NC 4.0** (MIT code) | Kyutai & Mirelo (`MuScriptor/muscriptor-small`, https://huggingface.co/MuScriptor/muscriptor-small, https://github.com/muscriptor/muscriptor) | Desktop WebGPU full-mix MuScriptor Small FP16 hybrid transcription decoder |
| `models/v4/muscriptor_medium_cond.onnx` | 11,926,695 | **CC BY-NC 4.0** (MIT code) | Kyutai & Mirelo (`MuScriptor/muscriptor-medium`, https://huggingface.co/MuScriptor/muscriptor-medium, https://github.com/muscriptor/muscriptor) | Desktop WebGPU High-detail MuScriptor Medium mel and class conditioner |
| `models/v4/muscriptor_medium_fp16.onnx` (+ 6 shards `muscriptor_medium_fp16.onnx_data.part00..05`) | 607,309,701 | **CC BY-NC 4.0** (MIT code) | Kyutai & Mirelo (`MuScriptor/muscriptor-medium`, https://huggingface.co/MuScriptor/muscriptor-medium, https://github.com/muscriptor/muscriptor) | Desktop WebGPU High-detail MuScriptor Medium FP16 hybrid transcription decoder |

### CC BY-NC-SA 4.0 Non-Commercial Runtime Model Weights (17 R2 Assets)

> **Non-Commercial Attribution Notice:** The seventeen neural model weight and configuration files listed below are licensed under the **Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License (CC BY-NC-SA 4.0)** (https://creativecommons.org/licenses/by-nc-sa/4.0/). They are **NOT** included in the AGPL-3.0-only Whipleash Git repository or static application bundle. They are hosted externally on `https://models.whipleash.app` and downloaded on demand directly by the user's browser into `whipleash-transcribe-opfs-v4` / `whipleash-transcribe-v2` strictly for free, non-commercial personal use in Whipleash's Audio to Tab tool. Anyone hosting or redistributing these weights must preserve attribution, share-alike terms, and the non-commercial restriction.

| Asset Path (`https://models.whipleash.app/...`) | Size (Bytes) | License | Attribution & Source | Purpose |
| --- | ---: | --- | --- | --- |
| `models/v2/guitab_e25.onnx` | 21,085,721 | **CC BY-NC-SA 4.0** | Daniele Morotti (`danmor/guitab`, https://huggingface.co/danmor/guitab) | Desktop clean Standard 6-string guitar tablature model |
| `models/v2/guitab_e24.onnx` | 9,504,911 | **CC BY-NC-SA 4.0** | Daniele Morotti (`danmor/guitab`, https://huggingface.co/danmor/guitab) | Mobile clean Standard 6-string guitar tablature model |
| `models/v2/chord_model.onnx` | 552,555 | **CC BY-NC-SA 4.0** | Daniele Morotti (`danmor/guitab`, https://huggingface.co/danmor/guitab) | Compact fallback chord-symbol estimation model |
| `models/v2/okarina_l.onnx` | 13,141,883 | **CC BY-NC-SA 4.0** | mazun (`mazun/rekord`, https://huggingface.co/mazun/rekord) | Desktop polyphonic note transcription (7-string guitar, 4-/5-string bass, ukulele, distorted guitar, alternate tunings) |
| `models/v2/okarina_m.onnx` | 2,896,039 | **CC BY-NC-SA 4.0** | mazun (`mazun/rekord`, https://huggingface.co/mazun/rekord) | Mobile polyphonic note transcription |
| `models/v2/cqt156.onnx` | 17,479,436 | **CC BY-NC-SA 4.0** | mazun (`mazun/rekord`, https://huggingface.co/mazun/rekord) | CQT frontend for Okarina note transcription |
| `models/v3/game_encoder.onnx` | 10,805,372 | **CC BY-NC-SA 4.0** | aaatmy / OpenVPI (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3, https://huggingface.co/aaatmy/game-small-onnx, https://github.com/openvpi/GAME) | Desktop vocal transcription feature encoder |
| `models/v3/game_segmenter.onnx` | 20,906,659 | **CC BY-NC-SA 4.0** | aaatmy / OpenVPI (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3, https://huggingface.co/aaatmy/game-small-onnx, https://github.com/openvpi/GAME) | Desktop vocal note boundary segmenter |
| `models/v3/game_estimator.onnx` | 19,335,163 | **CC BY-NC-SA 4.0** | aaatmy / OpenVPI (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3, https://huggingface.co/aaatmy/game-small-onnx, https://github.com/openvpi/GAME) | Desktop vocal note pitch estimator |
| `models/v3/game_dur2bd.onnx` | 2,632 | **CC BY-NC-SA 4.0** | aaatmy / OpenVPI (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3, https://huggingface.co/aaatmy/game-small-onnx, https://github.com/openvpi/GAME) | Desktop vocal duration-to-boundary helper |
| `models/v3/game_bd2dur.onnx` | 4,569 | **CC BY-NC-SA 4.0** | aaatmy / OpenVPI (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3, https://huggingface.co/aaatmy/game-small-onnx, https://github.com/openvpi/GAME) | Desktop vocal boundary-to-duration helper |
| `models/v3/game_config.json` | 198 | **CC BY-NC-SA 4.0** | aaatmy / OpenVPI (`aaatmy/game-small-onnx` / `openvpi/GAME` v1.0.3, https://huggingface.co/aaatmy/game-small-onnx, https://github.com/openvpi/GAME) | Desktop vocal runtime configuration |
| `models/v3/adtof_drums.onnx` | 2,171,762 | **CC BY-NC-SA 4.0** | thebluescreen / Mickael Zehren (`thebluescreen/adtof-drums-onnx` / `MZehren/ADTOF`, https://huggingface.co/thebluescreen/adtof-drums-onnx, https://github.com/MZehren/ADTOF) | Neural 5-class drum transcription model |
| `models/v3/transkun.onnx` | 53,391,226 | **CC BY-NC-SA 4.0** | TuesdayCrowd / Yujia Yan (`TuesdayCrowd/transkun-onnx` / `Yujia-Yan/Skipping-The-Frame-Level` 2.0, MIT export / CC BY-NC-SA 4.0 MAESTRO weights, https://huggingface.co/TuesdayCrowd/transkun-onnx, https://github.com/Yujia-Yan/Skipping-The-Frame-Level) | Polyphonic piano transcription encoder & decoder |
| `models/v3/transkun-heads.onnx` | 3,422,740 | **CC BY-NC-SA 4.0** | TuesdayCrowd / Yujia Yan (`TuesdayCrowd/transkun-onnx` / `Yujia-Yan/Skipping-The-Frame-Level` 2.0, https://huggingface.co/TuesdayCrowd/transkun-onnx, https://github.com/Yujia-Yan/Skipping-The-Frame-Level) | Polyphonic piano velocity and timing heads |
| `models/v3/transkun_windows.f32` | 98,304 | **CC BY-NC-SA 4.0** | TuesdayCrowd / Yujia Yan (`TuesdayCrowd/transkun-onnx`, Hann + 5 learned Gaussian analysis windows, https://huggingface.co/TuesdayCrowd/transkun-onnx) | Learned spectral analysis windows for piano transcription |
| `models/v4/dereverb_mbr_fp16.onnx` (+ 3 shards `dereverb_mbr_fp16.onnx_data.part00..02`) | 248,457,830 | **CC BY-NC-SA 4.0** | Sucial (`Sucial/Dereverb-Echo_Mel_Band_Roformer` V2 `dereverb_echo_mbr_v2_sdr_dry_13.4843.ckpt`, https://huggingface.co/Sucial/Dereverb-Echo_Mel_Band_Roformer) | Desktop WebGPU automatic room de-reverb preprocessing on wet live recordings |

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

## Public-Domain Demo Pack (`public/demo-assets/*`)

All audio, PDF, MusicXML, and cover image files under `public/demo-assets/` are public-domain works or original Whipleash charts/engravings managed by `scripts/generate-demo-assets.mjs` and contain zero third-party copyrighted material:

- **`public/demo-assets/cadillac-excerpt.m4a`** — Excerpt (`35.38s–56.60s`) from *"Cadillac"* performed by **Max Impact** of the **United States Air Force Band** (*Connected*, 2008; Composition & Arrangement: Matthew Geist; Lyrics: Matthew Geist and Regina Coonrod). Public domain (`PD-USGov-Military-Air Force` covering composition, arrangement, lyrics, performance, and recording). Source: https://commons.wikimedia.org/wiki/File:Cadillac_-_Max_Impact_-_United_States_Air_Force_Band.mp3 (originally from https://www.music.af.mil/Multimedia/Music/Public-Domain-Music/).
- **`public/demo-assets/sample-guitar-riff.m4a`** — Excerpt (`0.55s–10.00s`) from *"Desert Storm Blues"* performed by **Systems Go** of the **United States Air Force Band of Flight** (*Holding the Flag*, 2007; Composition: Wyatt). Public domain (`PD-USGov-Military-Air Force` covering composition, performance, and recording). Source: https://commons.wikimedia.org/wiki/File:Desert_Storm_Blues_-_Systems_Go_-_United_States_Air_Force_Band_of_Flight.mp3 (originally from https://www.music.af.mil/Multimedia/Music/Public-Domain-Music/).
- **`cadillac-lead-sheet.pdf`**, **`cadillac-cover.png`**, **`cello-suite-prelude.mxl`** (J.S. Bach BWV 1007, public domain), and **`cello-suite-prelude-cover.png`** — Original deterministic engravings and geometric covers generated for Whipleash (CC0).

See [`docs/DEMO_ASSETS.md`](docs/DEMO_ASSETS.md) for the complete asset ledger and checksums.
