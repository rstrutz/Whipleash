# Whipleash

A fast, dark-mode, **offline-first Progressive Web App (PWA)** songbook and setlist manager built for zero-signal rehearsals. Whipleash runs across Windows, macOS, and iOS with zero backend servers and syncs directly to a visible `/Whipleash/` folder in your own Google Drive.

## Key Features

- **100% Offline-First:** All songs, folders, setlists, PDFs, voice memos, and attachments are stored locally in IndexedDB (Dexie.js) and cached via Workbox so the app works reliably in Airplane Mode.
- **Modular Song Workspace:** Build each song from reorderable blocks:
  - **Markdown Text** for lyrics, notes, and structure
  - **Monospace Tab** blocks with horizontal scrolling (zero line-wrapping) and per-song font sizing
  - **Dual-Mode PDF Viewer** (PDF.js) with inline viewing and a Pop-Out Side Reader
  - **Practice Audio Player** for `.m4a`/`.mp3`/`.wav`/`.ogg`/`.flac` memos with 0.5x–1.25x pitch-preserved speed control and tight A-B looping
  - **YouTube Embeds** with timestamp support and an automatic offline fallback card
  - **File Attachments** (`.gp`, `.gpx`, images, etc.) with an inline image lightbox
- **Collapsible Quick-Note Drawer:** Dedicated per-song scratchpad for gear, tuning, or cue reminders with crash-safe auto-saving.
- **Folders, Tags & Fast Capture:** Flat folders paired with under-title tags for multi-tag filtering, instant Title/Artist/Tag search, and a collapsible metadata strip (Artist, Tuning, Key, BPM, Capo, Time Signature, Role, Status, Duration).
- **Parallel Setlists & Traversal:** Reference songs without duplicating them, organize with draggable section dividers, reorder via touch-safe grip handles, and step through gigs with context-aware **Prev / Next / Back** navigation and keyboard shortcuts.
- **Pure-Static Google Drive Sync & Backup:** Client-side OAuth (`drive.file` scope) with 3-way conflict copies, sequential offline media auto-caching (with a > 25 MB tap-to-download guard), and one-click `.zip` local backup export.

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS, React Router, Lucide Icons
- **Offline & Storage:** `vite-plugin-pwa` (Workbox), Dexie.js (IndexedDB), `jszip`
- **Media & UI:** `react-pdf` / `pdfjs-dist` (locally bundled worker), `react-markdown` + `remark-gfm`, `@dnd-kit`
- **Cloud Sync:** Google Identity Services (GIS) + Google Drive API v3 (no backend required)

## Google Drive Layout

```text
/Whipleash/
├── meta/
│   ├── folders.json
│   └── setlists.json
├── songs/
│   └── <songId>.json
└── media/
    └── <mediaId>.<ext>
