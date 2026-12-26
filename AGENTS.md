# Whipleash V2 Agent & Contributor Contract

Branch `v2` is strictly `schemaVersion: 2` native. All edits must preserve offline-first safety, mobile rehearsal ergonomics, and the frozen V2 contracts below.

## Frozen Data Contracts (`schemaVersion: 2`)
- **Entities (`src/db/schema.ts`):** `Folder`, `Song`, `Setlist`, `MediaMeta`, `MediaBlobRecord`, `SyncKV`.
- **SongBlocks:** 9 known discriminated variants (`lyrics`, `notes`, `chords`, `tab`, `score`, `pdf`, `audio`, `youtube`, `file`) plus lossless `UnknownSongBlock` (`__unknownRaw: true`), validated exclusively via `validateSongBlock` in `src/sync/validators.ts`.
- **Deletion Model:** `Folder` and `Song` support soft-delete (`deletedAt`) + 30-item Bin cap + `purgedAt` stubs. `Setlist` uses `deletedAt` tombstones ONLY (never `purgedAt`).
- **Media Storage:** Immutable content addressed by `mediaId` in `mediaMeta` + `mediaBlobs`; cover art must stay `<= 30 KB` (Safari-safe pipeline).

## Guardrails #1–#15 (Non-Negotiable)
1. **Zero V1 Compat Shims:** Strictly `schemaVersion: 2`; never reintroduce `driveFileId`, `quickNote`, or V1 migration shims outside allowlisted provider/test fixtures.
2. **Zero `mediaBlobs.toArray()`:** Never load all binary blobs into RAM; enumerate via `mediaBlobs.toCollection().primaryKeys()` and stream sequentially via `.get(id)`.
3. **Zero `db.backendDB()` Bypasses:** Use standard Dexie transactions + `sessionStorage` WAL (`src/db/mutations/wal.ts`) so hooks and schema invariants stay intact.
4. **Workbox Precache Hygiene:** Keep `alphatab/**`, `demo-assets/**`, `og-banner.png`, and `**/pdf.worker*.mjs` in `globIgnores`; zero duplicate precache URLs (`npm run check:precache`).
5. **Lazy Google GSI Only:** Never embed `accounts.google.com/gsi/client` in `index.html`; load lazily only on Settings / explicit Connect or Reconnect.
6. **Zero Closed-Modal Live Queries:** Mount modals/sheets conditionally only when open, and disable `useBinCount()` on routes where the Bin pill is hidden (e.g. `SongPage`).
7. **Single-Query Media Blocks:** Media cores (`PdfViewerCore`, Phase 5 `ScoreBlock`, `FileBlock`) resolve via one `useMediaObjectUrl(mediaId)` call (no duplicate `useLiveQuery` in wrapper components, and never key Object URL effects on `mediaMeta.syncStatus`).
8. **`react-pdf` Suspense Off:** Always pass `suspense={false}` to `<Document>` and `<Page>` to prevent `react-pdf@11` suspense/Object-URL revoke loops.
9. **Mobile Ergonomics (`< md` / `375px`):** All primary interactive touch targets `>= 44×44px`, inputs use `max-md:text-base` (no iOS zoom), and zero horizontal overflow or clipped search inputs at `375px`.
10. **WCAG AA Contrast (`>= 4.5:1`):** Support both Dark Studio and Outdoor Light using semantic tokens (`--color-canvas`, `--color-surface-*`, `--color-ink-*`, `--color-accent-*`).
11. **LED-Free Static Brand Assets:** `public/favicon.svg`, `logo-mark.svg`, and PWA icons stay static and LED-free; live sync status LED renders only in `<WhipleashLogo showStatusLed />`.
12. **Single-Instance Universal Pop-Out:** Popped-out elements render only a compact inline stub; `UniversalPopOut` renders ONE stable `<div>` root across Side / Fullscreen / Dual / Swap (pure CSS `order` swap, zero unmount/remount).
13. **Top-of-Stack Insertion:** Newly added song elements always insert at `index 0`, expand, smooth-scroll to top, and auto-focus.
14. **Exact 7-Layer `Esc` Stack:** Route all `Escape` dismissal strictly through `OverlayContext` + `useShortcuts` (1 layer per press, zero unauthorized standalone `Escape` `keydown` listeners, never stops Metronome):
    `L1 Modal/Dropdown (LIFO) → L2 Blur Input → L3 Exit Pop-Out Fullscreen → L4 Close Dual Pane B → L5 Dock Side Reader → L6 Restore Stage HUD → L7 Exit Stage Mode`.
15. **2-Channel AudioCoordinator:** Register media players (`AudioBlock`, Phase 5 `alphaTab`) on `'media'` and Metronome (Phase 6) on `'click'`. Song-to-song switches call `pauseChannel('media')`; leave-song / account-reset / destructive restore call `stopAll()`.

## Visual Craft Law (Matte Studio Rack + Printed Music Stand)
1. **Hairline Studio Racks Only:** Zero decorative icon boxes, `border-l` card stripes, `2×2` feature grids, or 4-box KPI strips: group rows in `divide-y divide-border-subtle` (max border depth `<= 2`).
2. **Semantic Tokens Only:** Use semantic `--color-*` tokens exclusively; zero raw Tailwind palette classes in UI chrome.
3. **Outdoor Light Legibility:** Lock `[data-theme="light"] --accent-text: #92400E` (`>= 5.5:1` over `#ECE1D9` and `#E4E4E7`) with `--accent-bg` and `--brand-mark` at `#B45309`.
4. **Amber Restraint:** Max `1` solid amber CTA and `<= 3` amber tints per viewport; `0` amber info callout banners.
5. **Locked Type & Numerals:** Use the 5-step scale `{11, 12, 14, 16, 20px}`, weights `400/500/600`, and `tabular-nums` on all numeric readouts.
6. **Geometry & Touch Rhythm:** Radii `{6, 8, 12px, 9999px}` with concentric `innerR = max(4, outerR - pad)`, icons `{12, 14, 16, 20px}`, desktop buttons `h-8`/`h-9`, mobile touch targets `>= 44px`.
7. **Zero Pill Clouds:** Render static metadata as flat dot-separated inline text; reserve button chrome strictly for interactive controls.
8. **Aligned Reading Rail:** Zero orphan grid rows; keep prose, settings, and footers on a consistent left-aligned reading rail.
9. **Icon Discipline:** Zero cliché icons (`Sparkles`, `Wand2`, `Rocket`, `PartyPopper`) and `< 35%` icon-bearing text buttons.
10. **Plain Musician Copy:** Zero dev/storage/spec jargon, zero repeated license/open-source/BYOC/PWA talk outside the legal footer & `/privacy`/`/terms`, zero em-dashes (U+2014), and zero `Copied!`.
11. **Tactile Rehearsal Ergonomics:** Apply `select-none` on rapid-tap controls and maintain `0px` mobile row dead strips.
12. **1-Frame Theme Flip:** Switch Dark Studio and Outdoor Light in one frame with zero smear transitions.
13. **Optical Polish:** Apply `ml-0.5` optical alignment on `<Play>`, `ring-1 ring-inset` on covers, edge fades on horizontal scrollers, and `text-balance`/`text-pretty` where appropriate.
14. **Overlay & Focus Hygiene:** Keep toasts at `z-40` strictly below `z-50` blocking modals; focus modal panels on mount (never auto-focus Close `×`).
15. **Zero Wave-1 or Wave-2 Slop:** No warm cream `#FBF9F5`, serifs, glassmorphism, gradients, glows, or bounce easing.
16. **Zero Nested Modals:** Flatten sub-steps and confirmations inline inside the active modal panel or move them to a dedicated route.
17. **Exception-Only Status Badges:** Leave normal/expected rows unadorned; reserve colored badges strictly for exceptions and actionable states (folder colors remain organizational markers).
18. **Zero Layout Shift (CLS Discipline):** Reserve explicit width/height or `aspect-ratio` with neutral tonal placeholders for async covers, canvases, waveforms, embeds, and lazy chunks.
19. **One Layout-Matched Neutral Skeleton:** Never chain mismatched loading states; omit skeletons on fast local reads (`< 100ms`).
20. **Intentional Copy, Full-Row Surfaces & Second-Pass Bloat Cut:** Reserve helper text strictly for non-obvious constraints, hardware limits, or destructive risks; make full rows clickable (zero tiny "View"/"Open" links, Guardrail #7 clean); follow proven spatial conventions with decision-critical context adjacent to its commit action; cut generic greetings, vanity KPIs, low-value row provenance metadata, and premature filter chrome on short/unpopulated lists.

## Session Handshake & Verification Gate
- **`/plan` Handshake:** Every `/plan` must end with **Open Questions / Edge-Case Choices (max 5)**.
- **`/goal` Verification:** Every `/goal` must run `npm run verify` (`lint`, `typecheck`, `vitest`, `build`, `check:precache`, `check:guardrails`) and produce a clean, PDF-exportable **Phase Walkthrough Artifact** containing the **5-Line Checkpoint Delta** at the top, a concise grouped Summary of Changes, Verification Gate table, Hygiene checks, and 2–4 embedded `vite preview` Desktop (`1440×900`) & Mobile (`375×812`) screenshots.
- **Test Fixtures:** Keep test `.whipleash.zip` fixtures strictly outside `public/` (under `tests/fixtures/`).
