# Demo Assets & Public Media Ledger

All Demo Pack files under `public/demo-assets/` are **100% original, royalty-free synthetic assets** generated deterministically by [`scripts/generate-demo-assets.mjs`](../scripts/generate-demo-assets.mjs). They contain zero third-party copyrighted audio, transcriptions, or images, are strictly excluded from Workbox precaching (`globIgnores: ['demo-assets/**']`), and stay well below the `250 KB` total budget.

## 1. Zero-Precache Demo Pack (`public/demo-assets/*`)

| File | Song / Entity | Deterministic `mediaId` | Format / Spec | Size | License / Provenance |
| --- | --- | --- | --- | ---: | --- |
| `midnight-static-loop.m4a` | *Midnight Static (Demo)* | `sample-media-midnight-audio` | AAC-LC mono 64 kbps, 44.1 kHz, 8.14s (4 bars @ 118 BPM, Em9–Cmaj7–Gmaj7–Dadd9) | 66.4 KB (68,028 B) | Original Whipleash synthesis (`generate-demo-assets.mjs`), AGPL-3.0 / CC0 |
| `midnight-static-chart.pdf` | *Midnight Static (Demo)* | `sample-media-midnight-pdf` | 2-page PDF 1.4 lead sheet (`E Std`, `Key Em`, `118 BPM`) | 2.0 KB (2,068 B) | Original Whipleash PDF generator, AGPL-3.0 / CC0 |
| `midnight-static-cover.png` | *Midnight Static (Demo)* | `sample-media-midnight-cover` | 256×256 RGB PNG (`<= 30 KB` Safari-safe limit) | 7.8 KB (7,948 B) | Original procedural geometric art, AGPL-3.0 / CC0 |
| `amber-horizon-score.mxl` | *Amber Horizon (Demo)* | `sample-media-amber-score` | 8-bar compressed MusicXML 3.1 (`Drop D`, `96 BPM`, Guitar + Bass Std+TAB staves) | 1.9 KB (1,961 B) | Original Whipleash MusicXML score, AGPL-3.0 / CC0 |
| `amber-horizon-cover.png` | *Amber Horizon (Demo)* | `sample-media-amber-cover` | 256×256 RGB PNG (`<= 30 KB` Safari-safe limit) | 3.3 KB (3,331 B) | Original procedural geometric art, AGPL-3.0 / CC0 |
| **Total** | **2 Demo Songs + 1 Folder + 1 Setlist** | **5 `sample-media-*` IDs** | **Hard Budget: `<= 250 KB` (256,000 B)** | **81.4 KB (83,336 B)** | **100% Original / Zero Third-Party IP** |

### Deterministic Entity IDs (`src/db/demoPack.ts`)
- Folder: `sample-folder-demo-repertoire` (**Demo Repertoire**, `isSample: true`, `localDirty: 0`)
- Song 1: `sample-song-midnight-static` (**Midnight Static (Demo)**, `E Std`, `Em`, `118 BPM` — Lyrics, Chords, `.m4a` Audio + 2 Saved Loops `Verse Groove` & `Chorus Lift`, 2-page PDF, Notes, Cover)
- Song 2: `sample-song-amber-horizon` (**Amber Horizon (Demo)**, `Drop D`, `Dm`, `96 BPM` — 8-bar `.mxl` Score, Drop D ASCII Tab, Notes, Cover)
- Setlist: `sample-setlist-friday-gig` (**Friday Gig (Demo)**, dividers + both demo songs with tuning transition note)

### Regenerating Demo Assets & Static Icons

```bash
# Regenerate LED-free static favicons + ~65% safe-zone maskable icon from public/logo-mark.svg
npm run generate:icons

# Regenerate all 5 deterministic files in public/demo-assets/ (requires ffmpeg in PATH or FFMPEG_PATH)
npm run generate:demo-assets
```

---

## 2. Public Brand & README Media Kit (`docs/media/*` & `public/og-banner.png`)

All presentation assets are generated/captured deterministically from the live production build (`vite preview`) via `scripts/capture-media.mjs`:

| Asset | Target Dimensions | Budget | Actual Size | Purpose |
| --- | --- | ---: | ---: | --- |
| `public/og-banner.png` | `1280×640` | `<= 150 KB` | 129.0 KB | Social preview card (precache-excluded, wired via `VITE_PUBLIC_URL`) |
| `docs/media/desktop-song-studio.png` | `1440×900` | `<= 250 KB` | 129.2 KB | Dark Studio Song Workspace + Side Reader |
| `docs/media/desktop-score-split.png` | `1440×900` | `<= 250 KB` | 109.7 KB | Dark Studio alphaTab 8-bar Drop D Score + ASCII Tab |
| `docs/media/outdoor-light-stage.png` | `1440×900` | `<= 250 KB` | 106.2 KB | Outdoor High-Contrast Light Stage Mode |
| `docs/media/mobile-3up-ios.png` | 3-up `375×812` composite | `<= 250 KB` | 125.1 KB | Mobile Home, Song Workspace, and Stage/Setlist showcase |
| `docs/media/demo.gif` | `960×600` animated GIF | `<= 3.5 MB` | 0.70 MB (735 KB) | End-to-end README product walkthrough |

### Re-Capturing Presentation Media

```bash
npm run build
node scripts/capture-media.mjs
```
