# Demo Assets & Public Media Ledger

All Sample Pack and Audio to Tab sample files under `public/demo-assets/` are 100% public-domain musical works and original Whipleash charts/engravings managed by [`scripts/generate-demo-assets.mjs`](../scripts/generate-demo-assets.mjs). Both studio audio excerpts are trimmed from U.S. Air Force Band public-domain recordings on Wikimedia Commons (`PD-USGov-Military-Air Force` covering composition, arrangement, lyrics, performance, and recording). Raw multi-MB source downloads are never committed to Git or `public/`. All files under `public/demo-assets/**` remain excluded from Workbox precaching (`globIgnores: ['demo-assets/**']`) and stay strictly below the `250 KB` total budget.

## 1. Zero-Precache Public-Domain Demo Assets (`public/demo-assets/*`)

| File | Song / Tool | Deterministic `mediaId` | Format / Spec | Size | Provenance & Public-Domain Basis |
| --- | --- | --- | --- | ---: | --- |
| `cadillac-excerpt.m4a` | *Cadillac* (Max Impact) | `sample-media-wayfaring-audio` | AAC-LC stereo 60 kbps, 44.1 kHz, 21.30s (`35.38s–56.60s`, Chorus Hook & Guitar Turnaround @ 176 BPM, Key F) | 160.3 KB (164,157 B) | `PD-USGov-Military-Air Force` (Composition & Arrangement: Matthew Geist; Lyrics: Matthew Geist & Regina Coonrod; Performance: Max Impact, U.S. Air Force Band, *Connected*, 2008) · https://commons.wikimedia.org/wiki/File:Cadillac_-_Max_Impact_-_United_States_Air_Force_Band.mp3 |
| `sample-guitar-riff.m4a` | `/audio-to-tab` Sample Riff (*Desert Storm Blues*, Systems Go) | *(static URL `/demo-assets/sample-guitar-riff.m4a`)* | AAC-LC mono 56 kbps, 44.1 kHz, 9.50s (`0.55s–10.00s`, 4-bar studio electric guitar riff intro) | 67.2 KB (68,797 B) | `PD-USGov-Military-Air Force` (Composition: Wyatt; Performance: Systems Go, U.S. Air Force Band of Flight, *Holding the Flag*, 2007) · https://commons.wikimedia.org/wiki/File:Desert_Storm_Blues_-_Systems_Go_-_United_States_Air_Force_Band_of_Flight.mp3 |
| `cadillac-lead-sheet.pdf` | *Cadillac* | `sample-media-wayfaring-pdf` | 1-page vector PDF 1.4 Band Lead Sheet (`E Std`, `Key F`, `176 BPM`, `4/4`) | 3.0 KB (3,027 B) | Public-domain work (*Cadillac*, USAF Band) · Original PDF engraving (`generate-demo-assets.mjs`), CC0 |
| `cadillac-cover.png` | *Cadillac* | `sample-media-wayfaring-cover` | 256×256 matte RGB PNG (`<= 15 KB` target, `<= 30 KB` Safari cap) | 0.9 KB (942 B) | Original matte studio geometric art, CC0 |
| `cello-suite-prelude.mxl` | *Cello Suite No. 1 (Prelude)* | `sample-media-cello-suite-score` | 8-bar compressed MusicXML 3.1 (`Drop D`, `Key D`, `88 BPM`, Solo Guitar Std+TAB, Bar 4 open-4th-string D3) | 2.4 KB (2,458 B) | J.S. Bach BWV 1007 (Public Domain) · Original Drop D engraving, CC0 |
| `cello-suite-prelude-cover.png` | *Cello Suite No. 1 (Prelude)* | `sample-media-cello-suite-cover` | 256×256 matte RGB PNG (`<= 15 KB` target, `<= 30 KB` Safari cap) | 1.0 KB (1,057 B) | Original matte studio geometric art, CC0 |
| **Total** | **2 Sample Songs + 1 Folder + 1 Setlist + Sample Riff** | **5 `sample-media-*` IDs + 1 static riff** | **Hard Budget: `<= 250 KB` (256,000 B)** | **234.8 KB (240,438 B)** | **100% Public Domain / Zero Third-Party Copyright** |

### Verified Wikimedia Commons Source Checksums (Temp-Only, Never Committed)
- `Cadillac_-_Max_Impact_-_United_States_Air_Force_Band.mp3` (`11,785,333 B`, source: `https://www.music.af.mil/Multimedia/Music/Public-Domain-Music/` via Wikimedia Commons): SHA-256 `2c3fe74d6df084ca7d499374acd99c5ce3564fce0c29cab3e2977c0bc6123bde`
- `Desert_Storm_Blues_-_Systems_Go_-_United_States_Air_Force_Band_of_Flight.mp3` (`3,792,633 B`, source: `https://www.music.af.mil/Multimedia/Music/Public-Domain-Music/` via Wikimedia Commons): SHA-256 `305fb52f9dccbcd8187e6de4a3834fed07839a964934eb87ded6d9d960a6eb31`

### Deterministic Entity IDs (`src/db/demoPack.ts`)
- Folder: `sample-folder-sample-songs` (**Sample Songs**, `isSample: true`, `localDirty: 0`)
- Song 1 (Band workflow): `sample-song-wayfaring-stranger` (**Cadillac**, `Max Impact`, `E Std`, `F`, `176 BPM`, `4/4`, `Full Band`, `4:06`, `Start: C4 (vocal)`, `Ready`: Lyrics with `B7` and `Bb7` for `B/Bb <-> H/B`, Band Roadmap, stereo `.m4a` Audio + 2 Saved Loops `Chorus Hook` & `Guitar Turnaround`, 1-page PDF Lead Sheet, Band Cues Notes, Cover)
- Song 2 (Solo workflow): `sample-song-cello-suite-prelude` (**Cello Suite No. 1 (Prelude)**, `J.S. Bach`, `Drop D`, `D`, `88 BPM`, `4/4`, `Solo Guitar`, `2:35`, `Start: D2 (open D)`, `Learning`: 8-bar Drop D `.mxl` Score, matching Bars 1-4 Drop D ASCII Tab, Pedal-D Chords `D | G/D | A7/D | D`, Practice Checklist Notes, Cover)
- Setlist: `sample-setlist-rehearsal` (**Rehearsal Setlist**, `Set 1` -> *Cadillac* -> *Cello Suite No. 1 (Prelude)* -> `Encore`, firing `Tuning switch: E Std -> Drop D`)

### Regenerating Sample Assets & Static Icons

```bash
# Regenerate LED-free static favicons + ~65% safe-zone maskable icon from public/logo-mark.svg
npm run generate:icons

# Regenerate deterministic PDF, covers, and MusicXML offline (preserves existing .m4a files)
npm run generate:demo-assets

# Re-fetch verified Wikimedia Commons MP3s into os.tmpdir() and re-encode both .m4a excerpts (requires ffmpeg)
node scripts/generate-demo-assets.mjs --fetch-audio
```

---

## 2. Public Brand & README Media Kit (`docs/media/*` & `public/og-banner.png`)

All presentation assets are generated and captured deterministically from the live `v2.4.1` production build (`vite preview`) via `scripts/capture-media.mjs`:

| Asset | Target Dimensions | Budget | Actual Size | Purpose |
| --- | --- | ---: | ---: | --- |
| `public/og-banner.png` | `1280×640` | `<= 150 KB` | 46.3 KB (47,454 B) | Social preview card featuring *Cadillac* (precache-excluded, wired via `VITE_PUBLIC_URL`) |
| `docs/media/desktop-dark-workspace.png` | `1440×900` | `<= 250 KB` | 133.7 KB (136,922 B) | Dark Studio Song Workspace & Side Reader (*Cadillac*, waveform, `Mix stems`, Saved Loops, Lead Sheet) |
| `docs/media/desktop-light-score.png` | `1440×900` | `<= 250 KB` | 132.4 KB (135,553 B) | Outdoor Light Drop D Score & Tab (*Cello Suite No. 1 (Prelude)*) |
| `docs/media/desktop-setlist-stage.png` | `1440×900` | `<= 250 KB` | 69.8 KB (71,513 B) | Stage Mode launched from *Rehearsal Setlist* (*Cadillac*) |
| `docs/media/desktop-audio-to-tab.png` | `1440×900` | `<= 250 KB` | 40.0 KB (40,944 B) | `/audio-to-tab` Stage 2 waveform trimmer & controls (`sample-guitar-riff.m4a`) |
| `docs/media/mobile-ios-trio.png` | 3-up `375×812` composite (`1280×840`) | `<= 250 KB` | 144.0 KB (147,422 B) | Mobile Home, *Cadillac* Workspace, and *Rehearsal Setlist* trio |
| `docs/media/demo.gif` | `960×600` animated GIF | `<= 3.5 MB` | 0.62 MB (654,339 B) | End-to-end `v2.4.1` README product walkthrough |

### Re-Capturing Presentation Media

```bash
npm run build
node scripts/capture-media.mjs
```
