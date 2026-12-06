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

## Session Handshake & Verification Gate
- **`/plan` Handshake:** Every `/plan` must end with **Open Questions / Edge-Case Choices (max 5)**.
- **`/goal` Verification:** Every `/goal` must run `npm run verify` (`lint`, `typecheck`, `vitest`, `build`, `check:precache`, `check:guardrails`) and produce a clean, PDF-exportable **Phase Walkthrough Artifact** containing the **5-Line Checkpoint Delta** at the top, a concise grouped Summary of Changes, Verification Gate table, Hygiene checks, and 2–4 embedded `vite preview` Desktop (`1440×900`) & Mobile (`375×812`) screenshots.
- **Test Fixtures:** Keep test `.whipleash.zip` fixtures strictly outside `public/` (under `tests/fixtures/`).
