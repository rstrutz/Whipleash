# Whipleash V1 → V2 Public-Release Deep Audit Report

> **Audit Scope:** Full read-only inspection of root configs ([package.json](../package.json), [vite.config.ts](../vite.config.ts), [vercel.json](../vercel.json), [index.html](../index.html), `tsconfig*.json`), build output (`dist/`), and all 56 source files under `src/`.

Overall, Whipleash V1 has an unusually solid offline-first foundation—clean soft-delete tombstones, a thoughtful 6-layer `Esc` stack ([OverlayContext.tsx](../src/context/OverlayContext.tsx)), pitch-locked A-B audio looping ([AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx)), and dual-mode PDF virtualization ([PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx)). However, several single-developer shortcuts, OOM landmines, OAuth/privacy gaps, and UX rough edges will break or alienate public musicians unless addressed before a GitHub V2 launch.

---

## 1. Public-Release Blockers & Hardcoded Assumptions

### 1.1 Developer-Only OAuth Client ID UX & Sticky Override Bug
* **Raw Client ID input front-and-center:** [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L302-L345) puts a monospace `"Google OAuth Web Client ID"` input labeled `(pre-filled from VITE_GOOGLE_CLIENT_ID)` directly above `"Connect Google Drive"`. Public users have no idea what an OAuth Web Client ID is, and editing it accidentally breaks sync.
* **`onBlur` permanently pins the env default in IndexedDB:** [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L321) calls `handleSaveClientId()` on blur, writing `clientIdInput` into `db.syncKV['oauthClientId']`. Because [loadOAuthClientId()](../src/sync/auth.ts#L135-L141) prefers `syncKV` over `VITE_GOOGLE_CLIENT_ID`, simply focusing and blurring the input permanently overrides the official app Client ID—breaking users if you ever rotate credentials.
* **Silent failures when Client ID is missing:** [AppShell.tsx](../src/components/layout/AppShell.tsx#L169), [SyncBanners.tsx](../src/components/sync/SyncBanners.tsx#L73), and [LargeMediaDownloadCard.tsx](../src/components/blocks/LargeMediaDownloadCard.tsx#L73) all call `connectGoogleDrive()` and ignore its `ConnectLaunchResult` (`missing-client-id` / `offline`), doing nothing with zero feedback.

### 1.2 Missing Google OAuth Public-App Prerequisites (`/privacy`, `/terms`, Consent, Script Loading)
* **No `/privacy` or `/terms` routes:** [App.tsx](../src/App.tsx#L63-L70) redirects all unknown paths (`*`) back to `/`. Moving a Google OAuth app out of "Testing" mode (100-user limit + unverified warning) to public "Production" requires a live Privacy Policy page on the same domain detailing `drive.file` scope usage and Google API Services Limited Use compliance.
* **Unconditional Google script injection:** [index.html](../index.html#L12) loads `https://accounts.google.com/gsi/client` on every boot—even for offline/local-only users who never opt into Drive sync. Lazy-load GSI only when the user visits Settings or clicks Connect/Reconnect.

### 1.3 One-Way Backup: `.zip` Export Exists, `.zip` Import / Restore Does Not
* [backupZip.ts](../src/sync/backupZip.ts#L29-L116) and [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L556-L612) let users export `whipleash-backup-YYYY-MM-DD.zip`, but there is **zero import/restore path anywhere in the codebase**. A musician relying on local backups who clears browser storage or switches devices has a `.zip` file Whipleash cannot read back.
* **Secondary backup defects:**
  * `buildLocalBackupZip` omits `mediaMeta.json` (losing `createdAt` and original filenames for any unreferenced blobs) while exporting soft-deleted tombstones and orphaned `mediaBlobs`.
  * [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L604-L611) renders `zipResult` errors in emerald green (`text-emerald-400`) because success and error share one string state.

### 1.4 Account Switching & `drive.file` Confusion Points
* **Disconnect leaves stale Drive state in IndexedDB:** [disconnectGoogleDrive()](../src/sync/auth.ts#L394-L404) and [SyncContext.tsx](../src/context/SyncContext.tsx#L262-L268) clear only the session token. They leave `driveFolder:*`, `lastSyncAt`, `song.driveFileId`, and `mediaMeta.syncStatus = 'synced'` intact. If a user switches from Account A to Account B:
  1. Account A's local songs get uploaded into Account B's Drive (mixing libraries with no warning).
  2. Already-synced local media (`syncStatus: 'synced'`) is **skipped** by [syncEngine.ts](../src/sync/syncEngine.ts#L307-L310) (which only queries `syncStatus === 'local-only'`), leaving Account B's Drive songs pointing to missing media!
* **No signed-in account identity:** The UI never shows which Google email is connected, and [auth.ts](../src/sync/auth.ts#L381) calls `requestAccessToken({ prompt: '' })` on reconnect, making account switching impossible after disconnect.
* **Internal spec jargon leaks into public copy:** [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L242) mentions `"Pure static Google Drive sync"` and [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L440) says `"Option A media cache"`—internal milestone terminology meaningless to musicians.
* **`drive.file` warning is buried:** [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L412-L422) puts the critical warning ("files manually dropped into `/Whipleash/` via Drive web UI are invisible") in `11.5px` muted text below the Connect controls.

### 1.5 Missing Onboarding & Fragile Sample-Seed Behavior
* **Empty sample songs fail to showcase the app:** [seed.ts](../src/db/seed.ts#L72-L124) creates two demo songs (`Midnight Static`, `Amber Horizon`) with `blocks: []`. Opening either immediately shows `"No blocks yet"` instead of demonstrating Markdown lyrics, ASCII tabs, or YouTube links.
* **Duplicate-seed hazard on Device 2:** [seed.ts](../src/db/seed.ts#L32-L74) mints fresh `crypto.randomUUID()` IDs per device. If a user on Device 2 edits anything (even tweaking a filterable song or folder, setting `hasUserEdited = '1'`) before connecting Drive, the first-sync untouched-seed guard in [syncEngine.ts](../src/sync/syncEngine.ts#L287-L303) is bypassed—uploading duplicate `Band`/`Personal`/`Covers` folders and demo songs into their Drive.
* **No first-run local-storage disclosure:** New users aren't told that Whipleash stores data locally in the browser (and that clearing site data wipes their songbook unless Drive Sync or ZIP Backup is used).

### 1.6 Unhandled Error States & Missing Error Boundary
* **Zero React Error Boundaries:** [App.tsx](../src/App.tsx) has no `<ErrorBoundary>`. A single malformed PDF, corrupted song record, or React render throw crashes the entire PWA with no recovery button or emergency backup link.
* **Database boot failures silently swallowed:** [App.tsx](../src/App.tsx#L35-L41) catches `ensureSeeded()` errors to `console.error` and still renders `<AppShell>` (`setReady(true)`). In Firefox Private Browsing or corrupted/quota-locked IndexedDB environments, the UI loads into a silently broken shell.
* **Missing `catch` blocks across modals & mutations:** [NewSongModal.tsx](../src/components/library/NewSongModal.tsx#L48-L67), [FolderModal.tsx](../src/components/library/FolderModal.tsx#L38-L49), [SetlistModal.tsx](../src/components/setlists/SetlistModal.tsx#L43-L55), [AddSongsToSetlistModal.tsx](../src/components/setlists/AddSongsToSetlistModal.tsx#L61-L68), [SongPage.tsx](../src/pages/SongPage.tsx#L314-L323), [BlockStack.tsx](../src/components/blocks/BlockStack.tsx#L93-L101), and [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L189-L201) use `try ... finally` with no `catch`, causing unhandled promise rejections and zero user error messaging on `QuotaExceededError` or IDB failures.
* **No file size / quota pre-flight check on upload:** [saveMediaFile()](../src/db/media.ts#L41-L69) unconditionally reads `await file.arrayBuffer()` into RAM with no size cap, quota check (`navigator.storage.estimate()`), or warning when a file exceeds `LARGE_MEDIA_THRESHOLD_BYTES` (25 MB).

### 1.7 Missing Open-Source Repository Essentials
* **Root directory is completely bare of OSS files:** No `README.md`, `LICENSE` (making the repo legally "all rights reserved" by default), `.env.example`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`, or `.github/` CI workflows / issue templates.
* **[package.json](../package.json#L1-L38) metadata & tooling gaps:** `"private": true`, `"version": "0.1.0"`, no `license`/`repository`/`homepage`/`bugs` fields, and **zero lint, format, unit test, or E2E test setup** (`eslint`, `prettier`, `vitest`, `playwright`) despite `data-testid` hooks already wired throughout the JSX.

---

## 2. Architecture, Code Health & Scalability Limits

### 2.1 Oversized Monoliths
| File | Lines | Core Responsibility Overload |
| --- | ---: | --- |
| [syncEngine.ts](../src/sync/syncEngine.ts) | 978 | `runSync()` alone is ~670 lines interleaving folder setup, seed clearing, media upload, 3-way merges, and media caching. |
| [mutations.ts](../src/db/mutations.ts) | 908 | Mixes Folder/Song/Block/Setlist CRUD with a custom `sessionStorage` WAL and raw `db.backendDB()` IDB bypasses. |
| [SongPage.tsx](../src/pages/SongPage.tsx) | 662 | Owns title auto-save, traversal math, shortcuts, PDF split-pane + `<1440px` sidebar guard, audio pause, and delete modal. |
| [SettingsPage.tsx](../src/pages/SettingsPage.tsx) | 617 | Combines OAuth config, Drive sync controls, live storage telemetry, orphan GC, and ZIP export UI. |
| [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx) | 600 | Mixes Dexie media loading, `AudioCoordinator`, `rAF` loop engine, pitch-lock adapter, and player controls. |
| [SongMetadataStrip.tsx](../src/components/song/SongMetadataStrip.tsx) | 577 | Combines pill summary, 10-field editor grid, and its own standalone debounced auto-save engine. |
| [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx) | 438 | Couples Dexie blob loading, ResizeObserver, page virtualization, and reader toolbar UI. |

### 2.2 Duplicated Logic & Subtle Bugs Caused by Duplication
* **4 separate auto-save + unload-flush implementations:**
  1. [useBlockContentAutoSave.ts](../src/hooks/useBlockContentAutoSave.ts) (with `sessionStorage` WAL)
  2. [QuickNoteDrawer.tsx](../src/components/song/QuickNoteDrawer.tsx#L15-L139) (near-verbatim copy)
  3. [SongPage.tsx](../src/pages/SongPage.tsx#L75-L96) (title edit—lacks WAL/sync flush, so abrupt reloads drop pending title changes)
  4. [SongMetadataStrip.tsx](../src/components/song/SongMetadataStrip.tsx#L89-L154) (metadata—also lacks WAL/sync flush)
  * **Double-write race in both #1 and #2:** On `visibilitychange` (`hidden`), [useBlockContentAutoSave.ts](../src/hooks/useBlockContentAutoSave.ts#L71-L80) and [QuickNoteDrawer.tsx](../src/components/song/QuickNoteDrawer.tsx#L88-L97) invoke `flush('unload')` (raw IDB `put` + WAL entry with `timestamp1`) *and immediately* invoke `updateSongBlockContent` / `updateSongQuickNote` (Dexie transaction + WAL entry with `timestamp2`), firing two concurrent `readwrite` transactions and risking stale WAL keys.
* **3 separate media Object-URL loaders with a mid-playback reset bug:** [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx#L92-L169), [FileBlock.tsx](../src/components/blocks/FileBlock.tsx#L28-L72), and [PdfBlock.tsx](../src/components/blocks/PdfBlock.tsx#L23-L41) / [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx#L165-L196) duplicate `useLiveQuery(mediaMeta)` + `getMediaObjectUrl`. Worse, [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx#L169) and [FileBlock.tsx](../src/components/blocks/FileBlock.tsx#L72) put `mediaMeta?.syncStatus` in the `useEffect` dependency array—so when background sync flips a local file from `'local-only'` → `'synced'`, the Object URL is revoked and recreated, **stopping active audio playback and wiping the user's A-B loop markers mid-practice**.
* **Duplicated optimistic `@dnd-kit` sorting:** Identical `optimisticOrder` reconciliation & sensor setup in [BlockStack.tsx](../src/components/blocks/BlockStack.tsx#L63-L91) and [SetlistDetailPage.tsx](../src/pages/SetlistDetailPage.tsx#L48-L82).
* **Duplicated status badge tables:** `STATUS_STYLE` / `STATUS_BADGE` / `STATUS_PILL` copied across [SongRow.tsx](../src/components/library/SongRow.tsx#L16-L29), [SortableSetlistRow.tsx](../src/components/setlists/SortableSetlistRow.tsx#L17-L30), and [SongMetadataStrip.tsx](../src/components/song/SongMetadataStrip.tsx#L66-L79) (with visual drift on `idea` text color).
* **7 copy-pasted modal overlays** with no shared accessible `<Modal>` primitive, plus duplicated `escapeDriveQueryValue` / `escapeQueryVal` in [driveApi.ts](../src/sync/driveApi.ts#L48-L50) and [syncEngine.ts](../src/sync/syncEngine.ts#L153-L155).

### 2.3 Weak TypeScript Types & Runtime Validation Gaps
* **Flat `SongBlock` instead of a discriminated union:** [schema.ts](../src/db/schema.ts#L33-L42) declares `content?`, `mediaId?`, `fileName?`, `mimeType?`, and `fileSize?` all optional on one interface. TypeScript cannot guarantee that `'pdf' | 'audio' | 'file'` blocks carry `mediaId` or that `'text' | 'tab' | 'youtube'` blocks carry `content`.
* **Misleading `ISOTimestamp = number` alias:** [schema.ts](../src/db/schema.ts#L1) names a Unix-ms number `ISOTimestamp`, inviting ISO-string mixups in V2.
* **Zero runtime validation on Drive JSON:** [downloadJson<T>()](../src/sync/driveApi.ts#L235-L244) blindly casts `(await res.json()) as T`. Neither `folders.json`, `setlists.json`, nor `songs/<id>.json` validates `schemaVersion` or required shapes (`blocks`, `tags`, `metadata`), so corrupted or future-version files will crash rendering.
* **Stringly-typed `syncKV`:** Keys (`'seeded'`, `'hasUserEdited'`, `'oauthClientId'`, `'lastSyncAt'`, `'driveFolder:*'`) are scattered across 4 files with manual `Number()`/`=== '1'` parsing.
* **Widened return type in [SyncContext.tsx](../src/context/SyncContext.tsx#L60-L62):** `downloadLargeMedia` widens `reason` from `'auth-required' | 'not-found' | 'error'` to `string`.

### 2.4 Dexie v1 → v2 Migration Risks
* **No `versionchange` / `blocked` lifecycle handlers ([db/index.ts](../src/db/index.ts)):** When a public user updates from V1 to V2 (`this.version(2)`) while another tab is open, Dexie's upgrade will block indefinitely, leaving the new tab stuck on `"Initializing Whipleash…"` ([App.tsx](../src/App.tsx#L47-L53)).
* **Raw `db.backendDB()` writes bypass Dexie hooks & schema invariants:** [flushSongQuickNoteSync](../src/db/mutations.ts#L430-L437) and [flushSongBlockContentSync](../src/db/mutations.ts#L569-L576) write straight to raw IndexedDB `objectStore('songs').put(...)`. Any V2 Dexie middleware, derived index column, or table split (e.g., separating `songBodies`) will be silently bypassed or desynchronized by these raw puts.
* **Indexing nullable `deletedAt` is a dead index in IndexedDB:** [db/index.ts](../src/db/index.ts#L23-L25) indexes `deletedAt`, but IndexedDB ignores `null` keys—forcing [db/hooks.ts](../src/db/hooks.ts#L7-L49) to do full-table `.toArray()` scans. Replacing it with an integer index (e.g., `isDeleted: 0 | 1`) in V2 requires a `.upgrade()` backfill and careful DTO translation to keep Drive JSON compatible.
* **Forward-incompatible sync envelope (`schemaVersion: 1`):** [syncEngine.ts](../src/sync/syncEngine.ts#L34-L47) never checks whether remote `schemaVersion > SYNC_SCHEMA_VERSION`. A user upgrading Desktop to V2 while Phone still runs cached V1 PWA will silently overwrite or strip new V2 fields on sync.

### 2.5 Bundle-Size Heavy Spots (Measured from `dist/assets/`)
* **Single monolithic 1.52 MB entry bundle:** `dist/assets/index-DwxhZdXo.js` is **1,523.6 KB** with zero route splitting (`React.lazy`) and zero dynamic imports:
  * `react-pdf` + `pdfjs-dist` are imported eagerly even on `LibraryPage` when no PDF exists.
  * `jszip` is bundled eagerly via `SettingsPage` → `backupZip.ts`.
  * `react-markdown`, `remark-gfm`, and `@dnd-kit/*` load on first paint before opening a song or setlist.
* **1.24 MB PDF worker eagerly precached by SW:** `dist/assets/pdf.worker.min-CIqJB0yW.mjs` (**1,242.1 KB**) is precached on first visit because [vite.config.ts](../vite.config.ts#L48-L49) globs `**/*.{js,mjs,...}` and bumps `maximumFileSizeToCacheInBytes` to `6 MB`, forcing ~2.8 MB of initial asset caching on mobile connections.
* **Duplicate precache entries in `dist/sw.js`:** `includeAssets` ([vite.config.ts](../vite.config.ts#L12-L17)) overlaps `workbox.globPatterns` (`png,svg`), listing `pwa-192x192.png`, `pwa-512x512.png`, `apple-touch-icon.png`, and `favicon.svg` **twice** in `precacheAndRoute`.

### 2.6 What Breaks at 500+ Songs or 2 GB of Media
1. **Instant Tab OOM on `/settings` ([SettingsPage.tsx](../src/pages/SettingsPage.tsx#L118-L126)):** `mediaStats` runs `db.mediaBlobs.toArray()` inside `useLiveQuery` just to sum `b.data.byteLength`! With 2 GB of cached media (or 300 MB on iOS), opening Settings loads **every binary ArrayBuffer into the JS heap simultaneously**—and re-runs on every single song/media DB write!
2. **Instant Tab OOM on Orphan Cleanup ([syncEngine.ts](../src/sync/syncEngine.ts#L957)):** `cleanupUnusedLocalMedia()` also calls `database.mediaBlobs.toArray()` instead of iterating primary keys (`mediaBlobs.toCollection().primaryKeys()`) and reading sizes from `mediaMeta`.
3. **Instant Tab OOM on ZIP Backup ([backupZip.ts](../src/sync/backupZip.ts#L37-L93)):** `buildLocalBackupZip` reads all `mediaBlobs` into RAM at once and builds a monolithic in-memory `JSZip` Blob. At >300 MB on mobile / >1–2 GB on desktop, allocation crashes the tab.
4. **N+1 Sequential Song Downloads on Every Sync ([syncEngine.ts](../src/sync/syncEngine.ts#L563-L690)):** Every sync run downloads **every single `songs/<id>.json` sequentially (1-by-1)** even when `remoteFile.modifiedTime` hasn't changed! At 500 songs (~150 ms/req), a no-op sync takes **~75 seconds** and fires 500+ API calls on every focus/manual sync, triggering Drive `429` throttling and token expiry.
5. **Whole-File JSON Race Conditions & Unbounded Tombstones ([syncEngine.ts](../src/sync/syncEngine.ts#L358-L544)):** `folders.json` and `setlists.json` have no ETag/`If-Match`/revision guard between download and `PATCH`, allowing silent lost updates when two devices sync concurrently. Soft-deleted tombstones and orphaned Drive `/Whipleash/media/` files are never pruned.
6. **Monolithic "Resumable" Upload & Unbounded Auto-Caching ([driveApi.ts](../src/sync/driveApi.ts#L313-L351), [syncEngine.ts](../src/sync/syncEngine.ts#L742-L811)):**
   * `uploadMediaBinary` initiates a resumable URI but sends the entire >5 MB `ArrayBuffer` in a single unchunked `PUT`, restarting from byte 0 on mobile hiccups.
   * On a fresh phone connecting to a 2 GB library of <25 MB MP3s/PDFs, `runSync` tries to auto-download **all 2 GB sequentially** into IndexedDB with no storage-budget cap, no Wi-Fi/on-demand toggle, and a single non-401 error aborts the loop before writing `LAST_SYNC_KV_KEY`.
7. **5× Simultaneous Full-Table `useSongs()` Reads on Every Keystroke:** Because [NewSongModal](../src/App.tsx#L73) and [QuickSearchModal](../src/App.tsx#L74) stay mounted at root and call `useSongs()` unconditionally even while closed, editing a song on desktop runs `db.songs.toArray()` (deserializing all 500+ full `Song` objects *including all their blocks & tabs*) across **5 live queries simultaneously** (`NewSongModal`, `QuickSearchModal`, `SongPage`, `ResizableSongSidebar`, plus `useSong(id)`) every 400 ms auto-save!
8. **Unvirtualized Lists:** [LibraryPage.tsx](../src/pages/LibraryPage.tsx#L216), [ResizableSongSidebar.tsx](../src/components/song/ResizableSongSidebar.tsx#L316), and [AddSongsToSetlistModal.tsx](../src/components/setlists/AddSongsToSetlistModal.tsx#L135) render all 500+ rows into the DOM on every keystroke.
9. **Memory / Resource Leaks & Lifecycle Issues:**
   * [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx#L49-L89) spawns **2 `IntersectionObserver`s per page** (200+ observers on a 100-page fake book) instead of 2 shared observers, and at 200% zoom (`dpr = 2`), 2–3 cached canvases can exceed ~170 MB GPU backing store (risking blank canvases on iOS Safari).
   * [FileBlock.tsx](../src/components/blocks/FileBlock.tsx#L145-L153) opens revocable `blob:` URLs in `target="_blank"`, breaking the opened tab as soon as the user switches songs (`revoke()` on unmount).
   * Missing `.catch()` on `getMediaObjectUrl()` in [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx#L149), [FileBlock.tsx](../src/components/blocks/FileBlock.tsx#L57), and [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx#L176) leaves `loading` stuck `true` forever if IDB rejects.
   * [PwaUpdateToast.tsx](../src/components/PwaUpdateToast.tsx#L12-L14) never clears its `setInterval`; [useTabFontSize.ts](../src/hooks/useTabFontSize.ts#L8) and [useCollapsedBlocks.ts](../src/hooks/useCollapsedBlocks.ts#L3) accumulate orphaned `localStorage` keys forever.

---

## 3. Cross-Browser, Mobile & PWA Gaps

### 3.1 iOS Safari & Standalone PWA Pitfalls
* **Implicit OAuth Redirect Trap in iOS Standalone Mode ([auth.ts](../src/sync/auth.ts#L158-L271)):** Navigating to `accounts.google.com` from an iOS Home Screen PWA launches an isolated `SFSafariViewController` whose `sessionStorage` does not share `whipleash:oauthReturnPath` with the standalone PWA, and redirecting back to `https://<origin>/#access_token=...` often leaves the user trapped inside the in-app Safari sheet rather than returning to the PWA context. Furthermore:
  * [captureOAuthRedirectHash()](../src/sync/auth.ts#L224-L234) silently drops `parsed.error` (e.g., `access_denied`, `redirect_uri_mismatch`) after stripping the hash.
  * [buildImplicitOAuthUrl()](../src/sync/auth.ts#L250-L259) omits a `state` CSRF parameter and relies on legacy OAuth 2.0 Implicit Grant (`response_type=token`).
* **Notch / Dynamic Island Collision on Mobile `SongPage`:** [AppShell.tsx](../src/components/layout/AppShell.tsx#L48) hides the top `<header>` on mobile song views while rendering `<SyncBanners />` at [AppShell.tsx](../src/components/layout/AppShell.tsx#L263) *without* `env(safe-area-inset-top)`. Any active sync/reconnect/conflict banner slides directly behind the iPhone status bar/notch, while [SongPage.tsx](../src/pages/SongPage.tsx#L374) adds duplicate safe-area padding below it.
* **Virtual Keyboard Overlap:** [index.css](../src/index.css#L11-L24) locks `html, body, #root` to `height: 100dvh; overflow: hidden;`, and overlays (`QuickNoteDrawer`, `NewSongModal`, `PdfSideReader`) do not react to `window.visualViewport` resize—causing the iOS soft keyboard to cover modal submit buttons or textarea bottoms.
* **iOS 7-Day Storage Eviction Blind Spot:** [SettingsPage.tsx](../src/pages/SettingsPage.tsx#L453-L458) labels `persistentStorage === 'denied'` as an innocuous grey `"Standard Storage"` pill with zero warning about Safari's 7-day script-writable storage eviction or guidance to install to Home Screen.
* **Missing `<meta name="mobile-web-app-capable" content="yes" />`** alongside deprecated `apple-mobile-web-app-capable` ([index.html](../index.html#L6)).

### 3.2 Audio Codec, Hardware & Browser Playback Quirks
* **Silent `.ogg` / unsupported-codec failure on iOS Safari:** [media.ts](../src/db/media.ts#L8) and [BlockStack.tsx](../src/components/blocks/BlockStack.tsx#L174) accept `.ogg` and `.flac`. iOS Safari does not play `.ogg` containers natively, and [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx#L369-L427) has **no `onError` handler on `<audio>`**—leaving the player permanently stuck at `0:00 / 0:00` with disabled controls and zero error message.
* **No Screen Wake Lock (`navigator.wakeLock`) or Media Session API (`navigator.mediaSession`):** Mobile/tablet screens dim and lock mid-song during rehearsals, and lock-screen / Bluetooth headphones / foot-switch transport buttons cannot control `AudioBlock`.
* **Firefox / Brave Privacy-Shield Fallback:** Blocking `accounts.google.com/gsi/client` forces desktop Firefox/Brave into [triggerImplicitOAuthRedirect](../src/sync/auth.ts#L390) (full-page redirect), requiring `${origin}/` to be whitelisted as an Authorized Redirect URI in addition to JS Origins.

### 3.3 Offline Edge Cases & Service Worker Update UX
* **Lie-Fi Hang (No Fetch Timeout):** [driveApi.ts](../src/sync/driveApi.ts#L112) uses bare `fetchImpl(...)` with **no `AbortController` timeout**. On captive venue Wi-Fi where `navigator.onLine === true`, a stalled socket holds `whipleash-sync` Web Lock and freezes the UI in `"Syncing…"` indefinitely.
* **Unsafe PWA Reload & Toast Overlap ([PwaUpdateToast.tsx](../src/components/PwaUpdateToast.tsx)):**
  * Clicking `"Reload"` calls `updateServiceWorker(true)` immediately without warning if a Drive sync is mid-flight or edits are unflushed.
  * No `offlineReady` confirmation so musicians know the app shell is cached before heading to an offline gig.
  * [vercel.json](../vercel.json) lacks explicit `Cache-Control: no-cache` headers for `/sw.js` and `/index.html` (and security headers like `X-Content-Type-Options` / CSP).
* **PWA Manifest Polish ([vite.config.ts](../vite.config.ts#L18-L46)):** Reuses the exact same `pwa-512x512.png` for both `any` and `maskable` (risking Android adaptive-icon clipping), omits `screenshots`/`categories`, and offers no `beforeinstallprompt` install button.

### 3.4 Touch Targets & Drag-and-Drop Ergonomics
* **Widespread sub-44px touch targets (fails WCAG 2.5.8 & HIG/Material guidelines):**
  * Grip handles ([SortableBlockCard.tsx](../src/components/blocks/SortableBlockCard.tsx#L137), [SortableSetlistRow.tsx](../src/components/setlists/SortableSetlistRow.tsx#L100)): **`28×28px`** (`h-7 w-7`).
  * Folder edit/delete icons ([FolderBar.tsx](../src/components/library/FolderBar.tsx#L87-L102)): **`20×20px`** (`p-1` + `12px` icon) permanently visible inside a horizontally scrollable bar—very easy to mis-tap Delete on touchscreens.
  * Song row `#tag` pills ([SongRow.tsx](../src/components/library/SongRow.tsx#L158)): ~`18px` tall inside clickable rows—tapping a song on mobile often triggers an accidental tag filter.
  * Top nav controls ([AppShell.tsx](../src/components/layout/AppShell.tsx#L201-L252)): `h-7` (`28px`); Audio speed/A-B buttons ([AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx#L533-L576)): ~`24–26px`.
* **Drag-and-Drop Accessibility & Sensor Bugs ([BlockStack.tsx](../src/components/blocks/BlockStack.tsx#L88-L91), [SetlistDetailPage.tsx](../src/pages/SetlistDetailPage.tsx#L79-L82)):**
  * **Zero `KeyboardSensor`:** Keyboard and screen-reader users literally cannot reorder song blocks or setlist items.
  * **Redundant `PointerSensor` + `TouchSensor` (`distance: 4`):** `PointerSensor` already processes touch; stacking `TouchSensor` without a press delay risks misfires and fighting vertical scroll.
  * **No `<DragOverlay>`:** Dragging a tall Markdown/PDF block drags a massive live card inline, obscuring drop targets.

### 3.5 Accessibility (`aria-*`, Focus Management, Contrast)
* **Zero focus trapping or focus restoration on all 8+ dialogs/drawers** (`QuickSearchModal`, `ShortcutsModal`, `NewSongModal`, `FolderModal`, `DeleteFolderModal`, `SetlistModal`, `DeleteSetlistModal`, `QuickNoteDrawer`, `PdfSideReader` mobile, `FileBlock` lightbox, `SongPage` delete modal). Pressing `Tab` escapes behind modal backdrops, and closing returns focus to `document.body`. Several modals (`ShortcutsModal`, delete dialogs, lightbox) don't even move initial focus into the dialog.
* **Invalid nested interactive elements:** [SongRow.tsx](../src/components/library/SongRow.tsx#L52-L170) and [SetlistsPage.tsx](../src/pages/SetlistsPage.tsx#L110-L184) nest `<button>` elements inside `<div role="button" tabIndex={0}>`, breaking screen readers and keyboard semantics.
* **Incomplete Combobox ARIA:** [QuickSearchModal.tsx](../src/components/overlays/QuickSearchModal.tsx#L85-L118) and [TagInput.tsx](../src/components/library/TagInput.tsx#L141-L198) lack `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, and `scrollIntoView` on arrow keys.
* **Invisible keyboard focus on Audio Scrubber:** [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx#L500-L516) hides the native `<input type="range">` via `opacity-0` without forwarding a `focus-visible` ring to the visual thumb.
* **Global `Esc` capture fights inner popups:** [useShortcuts.ts](../src/hooks/useShortcuts.ts#L50-L55) intercepts `Escape` in capture phase and immediately blurs `TagInput` instead of closing its autocomplete dropdown first.
* **WCAG AA Contrast Failures:** Pervasive `text-zinc-500` (`#71717a`, ~3.9:1 on `#18181b`) and `text-zinc-600` (`#52525b`, ~2.6:1 on `#09090b`) at `10.5px–12px` fail WCAG AA (4.5:1) and become hard to read on dark stages.

---

## 4. UI / UX & Workflow Friction (First-Time Musician's Perspective)

### 4.1 Feature Discoverability Gaps
* **Misleading Mobile PDF Button Label:** [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx#L337) labels the pop-out action `"Pop Out to Side"` even on phones (`< 768px`) where it launches a fullscreen modal—should read `"Full Screen"` on mobile. On desktop, the 50/50 split ([PdfSideReader.tsx](../src/components/blocks/PdfSideReader.tsx#L23)) isn't resizable, and popping out/docking resets the PDF back to Page 1 and 100% zoom.
* **Quick Note vs. Markdown Block Ambiguity:** On `< 640px` screens, [SongPage.tsx](../src/pages/SongPage.tsx#L509) hides the `"Quick Note"` text label, leaving an unlabelled icon right beside the Delete trash icon. First-time users also aren't told why Quick Note exists separately from `+ Text` blocks.
* **Hidden Shortcuts:** The `?` Shortcuts icon ([AppShell.tsx](../src/components/layout/AppShell.tsx#L237-L245)) is hidden below `768px`, cannot be opened by pressing `?`, and [AppShell.tsx](../src/components/layout/AppShell.tsx#L233) hardcodes `Ctrl+K` even on macOS (ignoring `⌘K`).
* **Missing Library Filter Dimensions:**
  * No **"Unfiled"** pill in [FolderBar.tsx](../src/components/library/FolderBar.tsx) — users cannot isolate unfiled songs to tidy up their library.
  * No filtering by **Tuning**, **Key**, or **Status** (`Idea` / `Learning` / `Ready`) despite all three being first-class metadata fields.
  * [TagFilterBar.tsx](../src/components/library/TagFilterBar.tsx#L39) wraps all tags indefinitely (`flex-wrap`); a library with 35+ tags will push the song list off the bottom of a mobile screen.

### 4.2 Visual Hierarchy & Mobile Navigation
* **Sync status completely disappears on phones (`< 640px`):** [AppShell.tsx](../src/components/layout/AppShell.tsx#L172) shows the pill at `lg:` and the icon at `sm: lg:hidden`—meaning phone users have **zero top-bar indicator** of Offline / Syncing / Synced / Local status.
* **Cramped Mobile Top Bar & Vertical Chrome Bloat:** On a 375px phone, `AppShell` squeezes Brand + 3 nav tabs + Search + New Song into one 48px row (a bottom tab bar would free space and improve thumb reach). On mobile `SongPage`, Header (48px) + Traversal Sub-Strip (40px) + Metadata Strip (~44px) + wrapping 6-button `"Add Block"` toolbar (~88px) consume **~220px** before a musician sees their chart.
* **Destructive Trash Icons Sitting Next to Primary Actions:** Song Delete sits 6px from Quick Note ([SongPage.tsx](../src/pages/SongPage.tsx#L519-L527)); Folder Delete sits inside every folder chip ([FolderBar.tsx](../src/components/library/FolderBar.tsx#L91-L102)); Block Delete sits next to Collapse ([SortableBlockCard.tsx](../src/components/blocks/SortableBlockCard.tsx#L207-L215)).

### 4.3 Unnecessary Clicks in Core Workflows
* **Adding a Song & Attaching Files:**
  * `NewSongModal` omits Tuning/Key/BPM, forcing an extra `Edit Info` expansion right after creating a song.
  * [BlockStack.tsx](../src/components/blocks/BlockStack.tsx#L162-L187) only accepts 1 file at a time (no `multiple`, no drag-and-drop dropzone onto the song, no paste-to-add YouTube URL/image).
  * The `"+ Add Block"` toolbar only appears at the **top** of `BlockStack`, yet appends new blocks to the **bottom**—forcing scroll ping-pong on multi-block songs.
* **Editing Blocks (Redundant Double Toolbars):** Every block renders two stacked header bars (`SortableBlockCard`'s header + the inner block's own toolbar), even though [SortableBlockCard.tsx](../src/components/blocks/SortableBlockCard.tsx#L25) already defines an unused `headerActions` slot! Text/Tab blocks also lack double-click-to-edit and `Cmd/Ctrl+Enter` to exit editing.
* **Rehearsing & Building a Setlist:**
  * [SetlistDetailPage.tsx](../src/pages/SetlistDetailPage.tsx#L210-L235) has no **"Start Rehearsal / Open #1"** button, no **total or per-set duration** (even though `metadata.duration` exists!), and no **tuning-change warning** between adjacent songs.
  * [AddSongsToSetlistModal.tsx](../src/components/setlists/AddSongsToSetlistModal.tsx) lacks folder/tag filter chips, and you can't add a song to a setlist from `SongPage` or `LibraryPage`.
  * Opening a song via `Ctrl+K` ([QuickSearchModal.tsx](../src/components/overlays/QuickSearchModal.tsx#L51-L54)) drops `?fromSetlist=...`, breaking setlist rehearsal context.
  * [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx) has no `±5s` skip buttons, no `±0.5s` loop nudging, no `Space` play/pause shortcut, and forgets loop markers/speed as soon as you switch songs.

---

## 5. High-Leverage V2 Feature Opportunities

Grounded directly in existing schema fields, block architecture, `AudioCoordinator`, and `useShortcuts`:

1. **Full `.zip` Import / Restore (Merge or Replace)**
   * *Leverage:* [backupZip.ts](../src/sync/backupZip.ts) already writes the exact `/Whipleash/` tree; extracting merge logic from [syncEngine.ts](../src/sync/syncEngine.ts) lets ZIP restore reuse 3-way conflict handling.
   * *Schema/State:* Add optional `meta/manifest.json` (`schemaVersion`, `exportedAt`) and `meta/mediaMeta.json` to ZIP exports (backward-compatible with V1 zips).

2. **Gig / Stage Mode (Wake Lock + Auto-Scroll + Pedal-Ready Controls)**
   * *Leverage:* [traversal.ts](../src/utils/traversal.ts) and [shortcuts.ts](../src/config/shortcuts.ts) already handle setlist stepping (Bluetooth pedals like AirTurn send `ArrowLeft`/`ArrowRight`/`PageUp`/`PageDown`); `SongMetadata.duration` enables default scroll speed estimation.
   * *Schema/State:* Transient `isGigMode` UI state + `navigator.wakeLock`; optional `Song.autoScrollBpmOrRate?: number` (or `localStorage` per-song speed).

3. **Persistent Audio Practice Loops, Transport Shortcuts & Media Session API**
   * *Leverage:* [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx) already has `rAF` A-B looping + pitch-locked speed presets, and [audioCoordinator.ts](../src/utils/audioCoordinator.ts) already tracks `activeId`.
   * *Schema/State:* Add optional `savedLoops?: Array<{ id: string; label: string; start: number; end: number }>` and `defaultPlaybackRate?: number` on the `'audio'` `SongBlock` variant; extend `SHORTCUT_DEFINITIONS` with `AUDIO_PLAY_PAUSE` (`Space`), `AUDIO_SEEK_BACK` / `AUDIO_SEEK_FWD`.

4. **Built-In Metronome & Tap Tempo Bound to `SongMetadata.bpm` / `timeSignature`**
   * *Leverage:* `SongMetadata.bpm` and `SongMetadata.timeSignature` already exist ([schema.ts](../src/db/schema.ts#L23-L25)); a zero-dependency Web Audio API lookahead clock is <4 KB and works 100% offline.
   * *Schema/State:* None—reads/writes existing `song.metadata.bpm` and `timeSignature`.

5. **Setlist Intelligence: Auto-Summed Runtime, Per-Set Timing & Tuning-Change Badges**
   * *Leverage:* `SongMetadata.duration`, `SongMetadata.tuning`, and `SetlistItem` dividers are already loaded on [SetlistDetailPage.tsx](../src/pages/SetlistDetailPage.tsx) and [SetlistsPage.tsx](../src/pages/SetlistsPage.tsx).
   * *Schema/State:* Zero schema changes; add a pure `parseDurationSeconds()` utility and render per-divider runtime + inline tuning-transition warnings (`Drop D → E Std`).

6. **ChordPro Syntax & Live Transpose / Capo Helper in `TextBlock`**
   * *Leverage:* [TextBlock.tsx](../src/components/blocks/TextBlock.tsx) already toggles Edit/Preview and `SongMetadata` already tracks `key` and `capo`.
   * *Schema/State:* Add optional `format?: 'markdown' | 'chordpro'` on the `'text'` `SongBlock` variant (default `'markdown'`); keep live transpose offset in local state (with a `"Bake Transpose"` write action).

7. **Drag-and-Drop Multi-File Ingestion & Single-Song Shareable Export / Print View**
   * *Leverage:* [media.ts](../src/db/media.ts) already normalizes MIME types by extension; [backupZip.ts](../src/sync/backupZip.ts) already packages songs + referenced media.
   * *Schema/State:* None. Drop PDF/audio/image files anywhere on `SongPage` to auto-create typed blocks; add `@media print` stylesheet for clean gig setlist sheets and single-song `.whipleash.zip` sharing.

8. **Library Facet Filtering (Unfiled, Tuning, Key, Status) + Per-Setlist Song Notes**
   * *Leverage:* [songFilter.ts](../src/utils/songFilter.ts) and [LibraryFilterContext.tsx](../src/context/LibraryFilterContext.tsx) already centralize filtering; `SetlistItem` is already a clean union ([schema.ts](../src/db/schema.ts#L61-L63)).
   * *Schema/State:* Extend `activeFolderId` with `'unfiled'`, add optional `tuning`/`status` filters to `SongFilterCriteria`, and add optional `note?: string` to `{ type: 'song' }` in `SetlistItem`.

---

## 6. Prioritized V2 Execution Roadmap

### A. Pre-Public Must-Fixes (Stability, Trust, Onboarding)

| # | Item | Impact | Effort | Files Touched |
| --- | --- | --- | --- | --- |
| A1 | **Fix 2 GB Media OOM Crashes** (replace `mediaBlobs.toArray()` with primary-key scans + `mediaMeta.size` in Settings telemetry & orphan GC; add upload size/quota pre-check) | High | S | [SettingsPage.tsx](../src/pages/SettingsPage.tsx), [syncEngine.ts](../src/sync/syncEngine.ts), [media.ts](../src/db/media.ts), [BlockStack.tsx](../src/components/blocks/BlockStack.tsx) |
| A2 | **Harden Google OAuth for Public Users** (hide Client ID under "Advanced / Self-Hosting", stop `onBlur` pinning env default, lazy-load `gsi/client`, surface `ConnectLaunchResult` & redirect `#error=`, show connected Google email, reset Drive IDs/sync status safely on account switch, add `state` param / evaluate PKCE or GIS-first flow for iOS PWA) | High | L | [auth.ts](../src/sync/auth.ts), [SyncContext.tsx](../src/context/SyncContext.tsx), [SettingsPage.tsx](../src/pages/SettingsPage.tsx), [AppShell.tsx](../src/components/layout/AppShell.tsx), [SyncBanners.tsx](../src/components/sync/SyncBanners.tsx), [LargeMediaDownloadCard.tsx](../src/components/blocks/LargeMediaDownloadCard.tsx), [index.html](../index.html) |
| A3 | **Add `/privacy` & `/terms` Routes + Remove Internal Jargon** (required for Google OAuth public verification; replace `"Option A media cache"` / `"Pure static"` copy; clarify `drive.file` upfront) | High | S | [App.tsx](../src/App.tsx), [SettingsPage.tsx](../src/pages/SettingsPage.tsx), new `src/pages/PrivacyPage.tsx` |
| A4 | **Add `.zip` Import & Restore** (validate archive, merge or replace cleanly, include `mediaMeta.json` & `manifest.json`, fix green error message color) | High | M | [backupZip.ts](../src/sync/backupZip.ts), [SettingsPage.tsx](../src/pages/SettingsPage.tsx) |
| A5 | **Global Error Boundary, DB Boot Recovery & Mutation Error Handling** (wrap app & PDF viewer in ErrorBoundary, show actionable error screen if IDB fails in private browsing, add `catch` + user feedback across all modals/mutations, add `AbortController` timeouts to `driveApi.ts` for Lie-Fi) | High | M | [App.tsx](../src/App.tsx), [driveApi.ts](../src/sync/driveApi.ts), [NewSongModal.tsx](../src/components/library/NewSongModal.tsx), [FolderModal.tsx](../src/components/library/FolderModal.tsx), [SetlistModal.tsx](../src/components/setlists/SetlistModal.tsx), [AddSongsToSetlistModal.tsx](../src/components/setlists/AddSongsToSetlistModal.tsx), [SongPage.tsx](../src/pages/SongPage.tsx), new `src/components/ErrorBoundary.tsx` |
| A6 | **Open-Source Repo Foundations & CI** (add `README.md`, `LICENSE`, `.env.example`, `CONTRIBUTING.md`, `SECURITY.md`, `.github/workflows/ci.yml`, `eslint` + `vitest` baseline, update `package.json` metadata) | High | M | [package.json](../package.json), new `README.md`, `LICENSE`, `.env.example`, `CONTRIBUTING.md`, `SECURITY.md`, `.github/workflows/ci.yml` |
| A7 | **First-Run Onboarding & Rich Demo Songs** (populate demo songs with sample Markdown lyrics + ASCII tab, use deterministic sample IDs or an `isSample` flag + `"Clear Demo Content"` button to prevent Device-2 seed duplication, explain local-first storage & Safari Home Screen persistence) | Med | M | [seed.ts](../src/db/seed.ts), [syncEngine.ts](../src/sync/syncEngine.ts), [LibraryPage.tsx](../src/pages/LibraryPage.tsx) |

---

### B. Architectural Refactors to Do First (Before Major V2 Features)

| # | Item | Impact | Effort | Files Touched |
| --- | --- | --- | --- | --- |
| B1 | **Incremental Drive Sync + Schema Version Guards** (store `remoteModifiedTime` / `md5Checksum` on `Song` to skip unchanged song downloads—cutting 500-song no-op sync from 500 GETs to 0; add `schemaVersion` forward-compat check + runtime JSON validation; isolate media caching failures so 1 bad file doesn't abort sync; split `syncEngine.ts` into `mergeFolders`, `mergeSetlists`, `mergeSongs`, `syncMedia`) | High | L | [syncEngine.ts](../src/sync/syncEngine.ts), [driveApi.ts](../src/sync/driveApi.ts), [schema.ts](../src/db/schema.ts), new `src/sync/validators.ts` & modular `src/sync/steps/*` |
| B2 | **Route & Heavy-Dependency Code Splitting + SW Precache Fix** (`React.lazy` for pages + `PdfViewerCore` + `TextBlock` Markdown + dynamic `import('jszip')`; stop eager precaching of 1.24 MB `pdf.worker.min.mjs` or use runtime cache; remove duplicate `includeAssets`/`globPatterns` entries; add `Cache-Control` headers in `vercel.json`) | High | M | [App.tsx](../src/App.tsx), [BlockStack.tsx](../src/components/blocks/BlockStack.tsx), [PdfBlock.tsx](../src/components/blocks/PdfBlock.tsx), [PdfSideReader.tsx](../src/components/blocks/PdfSideReader.tsx), [backupZip.ts](../src/sync/backupZip.ts), [vite.config.ts](../vite.config.ts), [vercel.json](../vercel.json) |
| B3 | **Dexie v2 Migration Prep & Query Scalability** (add `db.on('versionchange')` / `db.on('blocked')` handlers; replace raw `db.backendDB()` puts or centralize schema-safe flush; split `mutations.ts` by entity; mount `NewSongModal` & `QuickSearchModal` lazily only when open so closed modals don't hold live `useSongs()` queries; separate lightweight song index/list queries or virtualize 500+ song lists) | High | L | [db/index.ts](../src/db/index.ts), [db/hooks.ts](../src/db/hooks.ts), [db/mutations.ts](../src/db/mutations.ts), [App.tsx](../src/App.tsx), [LibraryPage.tsx](../src/pages/LibraryPage.tsx), [ResizableSongSidebar.tsx](../src/components/song/ResizableSongSidebar.tsx) |
| B4 | **Discriminated Union `SongBlock` & Typed `SyncKV`** (convert `SongBlock` into strict per-type union; rename `ISOTimestamp` → `EpochMs`; wrap `syncKV` in typed getters/setters) | Med | M | [schema.ts](../src/db/schema.ts), [mutations.ts](../src/db/mutations.ts), [BlockStack.tsx](../src/components/blocks/BlockStack.tsx), all `src/components/blocks/*.tsx` |
| B5 | **Unify Shared Hooks & Accessible `<Modal>` Primitive** (extract `useMediaObjectUrl` fixing the `syncStatus` playback-reset bug + adding `.catch()`; unify auto-save/WAL hook & fix `visibilitychange` double-write; extract `useOptimisticSortable`; create accessible `<Modal>` with focus trap + focus restoration; deduplicate `STATUS_STYLE`) | High | M | [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx), [FileBlock.tsx](../src/components/blocks/FileBlock.tsx), [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx), [useBlockContentAutoSave.ts](../src/hooks/useBlockContentAutoSave.ts), [QuickNoteDrawer.tsx](../src/components/song/QuickNoteDrawer.tsx), [SongMetadataStrip.tsx](../src/components/song/SongMetadataStrip.tsx), [SongPage.tsx](../src/pages/SongPage.tsx), all modals |

---

### C. High-Impact Quick Wins (< 1 Day Each)

| # | Item | Impact | Effort | Files Touched |
| --- | --- | --- | --- | --- |
| C1 | **Fix Audio `<audio onError>` (iOS `.ogg` clarity), Scrubber Focus Ring, and `±5s` Skip Controls** | High | S | [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx) |
| C2 | **Fix Mobile `SyncBanners` Safe-Area Collision & Restore `< 640px` Sync Status Indicator** | High | S | [AppShell.tsx](../src/components/layout/AppShell.tsx), [SyncBanners.tsx](../src/components/sync/SyncBanners.tsx), [SongPage.tsx](../src/pages/SongPage.tsx) |
| C3 | **Add `KeyboardSensor` to DnD + Fix Nested Interactive Roles (`SongRow` & `SetlistsPage`)** | High | S | [BlockStack.tsx](../src/components/blocks/BlockStack.tsx), [SetlistDetailPage.tsx](../src/pages/SetlistDetailPage.tsx), [SongRow.tsx](../src/components/library/SongRow.tsx), [SetlistsPage.tsx](../src/pages/SetlistsPage.tsx) |
| C4 | **Fix Touch Targets (`>= 44px` on mobile) & WCAG AA Text Contrast (`zinc-500/600` → `zinc-400`)** (move Folder edit/delete out of scroll pills or into overflow; move Song delete into `⋯` menu; show `"Quick Note"` tooltip/label) | High | S | [FolderBar.tsx](../src/components/library/FolderBar.tsx), [SortableBlockCard.tsx](../src/components/blocks/SortableBlockCard.tsx), [SortableSetlistRow.tsx](../src/components/setlists/SortableSetlistRow.tsx), [SongPage.tsx](../src/pages/SongPage.tsx), [SongRow.tsx](../src/components/library/SongRow.tsx) |
| C5 | **Eliminate Double Block Toolbars via `SortableBlockCard.headerActions` + Add Bottom `"+ Add Block"` Trigger** | Med | S | [SortableBlockCard.tsx](../src/components/blocks/SortableBlockCard.tsx), [BlockStack.tsx](../src/components/blocks/BlockStack.tsx), [TextBlock.tsx](../src/components/blocks/TextBlock.tsx), [TabBlock.tsx](../src/components/blocks/TabBlock.tsx) |
| C6 | **PDF UX Quick Polish** (change mobile button text to `"Full Screen"`, preserve `currentPage` & `zoom` across pop-out/dock, share 2 `IntersectionObserver`s across all pages instead of 2 per page) | Med | S | [PdfViewerCore.tsx](../src/components/blocks/PdfViewerCore.tsx), [PdfBlock.tsx](../src/components/blocks/PdfBlock.tsx), [PdfSideReader.tsx](../src/components/blocks/PdfSideReader.tsx) |
| C7 | **Add `"Unfiled"` Folder Pill, Collapsible `TagFilterBar`, OS-Aware `⌘K`/`Ctrl+K`, & `?` Shortcut** | Med | S | [FolderBar.tsx](../src/components/library/FolderBar.tsx), [TagFilterBar.tsx](../src/components/library/TagFilterBar.tsx), [songFilter.ts](../src/utils/songFilter.ts), [shortcuts.ts](../src/config/shortcuts.ts), [AppShell.tsx](../src/components/layout/AppShell.tsx) |
| C8 | **PWA Toast Safety & Cleanup** (clear `setInterval` on unmount, guard reload while `isSyncing`, add `offlineReady` confirmation, dedicated maskable icon asset, fix `mobile-web-app-capable`) | Med | S | [PwaUpdateToast.tsx](../src/components/PwaUpdateToast.tsx), [vite.config.ts](../vite.config.ts), [index.html](../index.html) |

---

### D. Major V2 Feature Milestones (Recommended Build Order)

| Order | Milestone | Impact | Effort | Files Touched |
| --- | --- | --- | --- | --- |
| **1** | **Setlist Intelligence & Rehearsal Launch** (auto-summed gig & per-set durations from `metadata.duration`, tuning-change indicators between songs, `"Start Rehearsal"` button, `"Add to Setlist"` from `SongPage`, folder/tag filters in picker, optional per-setlist `item.note`) | High | M | [schema.ts](../src/db/schema.ts), [mutations.ts](../src/db/mutations.ts), [SetlistsPage.tsx](../src/pages/SetlistsPage.tsx), [SetlistDetailPage.tsx](../src/pages/SetlistDetailPage.tsx), [SortableSetlistRow.tsx](../src/components/setlists/SortableSetlistRow.tsx), [AddSongsToSetlistModal.tsx](../src/components/setlists/AddSongsToSetlistModal.tsx), [ResizableSongSidebar.tsx](../src/components/song/ResizableSongSidebar.tsx) |
| **2** | **Stage / Gig Mode (Wake Lock + Auto-Scroll + Pedal Controls + Mobile Bottom Nav)** (distraction-free performance layout, `navigator.wakeLock`, BPM/duration-assisted auto-scroll, Bluetooth pedal keybinds, resizable desktop PDF split pane) | High | L | [SongPage.tsx](../src/pages/SongPage.tsx), [PdfSideReader.tsx](../src/components/blocks/PdfSideReader.tsx), [shortcuts.ts](../src/config/shortcuts.ts), [AppShell.tsx](../src/components/layout/AppShell.tsx), new `src/hooks/useWakeLock.ts` & `src/hooks/useAutoScroll.ts` |
| **3** | **Pro Practice Audio & Built-In Metronome** (saved named A-B loops + default speed persisted on audio blocks, `±0.5s` loop nudging, `Space`/`A`/`B`/`L` shortcuts, Media Session API, offline Web Audio metronome + Tap Tempo bound to `metadata.bpm`/`timeSignature`) | High | L | [schema.ts](../src/db/schema.ts), [AudioBlock.tsx](../src/components/blocks/AudioBlock.tsx), [audioCoordinator.ts](../src/utils/audioCoordinator.ts), [shortcuts.ts](../src/config/shortcuts.ts), [SongMetadataStrip.tsx](../src/components/song/SongMetadataStrip.tsx), new `src/utils/metronome.ts` |
| **4** | **ChordPro Mode & Live Transpose + Drag-Drop Multi-File Ingestion** (inline `[Am]` chord rendering + semitone transpose/capo helper in `TextBlock`; drag-and-drop multi-file upload + paste URL/image auto-routing in `BlockStack`) | High | M | [schema.ts](../src/db/schema.ts), [TextBlock.tsx](../src/components/blocks/TextBlock.tsx), [BlockStack.tsx](../src/components/blocks/BlockStack.tsx), new `src/utils/chordpro.ts` |
| **5** | **Library Facet Filters, Storage-Aware Sync Controls & Single-Song Share / Print** (Tuning/Key/Status library filters, Wi-Fi/on-demand media sync policy + chunked resumable Drive uploads + Drive orphan cleanup, printable setlist CSS & single-song `.whipleash.zip` share via Web Share API) | Med | L | [LibraryFilterContext.tsx](../src/context/LibraryFilterContext.tsx), [songFilter.ts](../src/utils/songFilter.ts), [LibraryPage.tsx](../src/pages/LibraryPage.tsx), [driveApi.ts](../src/sync/driveApi.ts), [syncEngine.ts](../src/sync/syncEngine.ts), [backupZip.ts](../src/sync/backupZip.ts), [SettingsPage.tsx](../src/pages/SettingsPage.tsx), [index.css](../src/index.css) |
