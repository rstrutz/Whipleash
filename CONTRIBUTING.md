# Contributing to Whipleash

Thank you for your interest in improving Whipleash! This repository is licensed under **AGPL-3.0-only** and built as a strictly local-first, offline-safe PWA (`schemaVersion: 2`).

## Getting Started

1. **Fork & clone** the repository and install dependencies with Node.js 22+:
   ```bash
   npm ci
   npm run dev
   ```
2. **Copy `.env.example` to `.env.local`** if you want to test Dropbox or Google Drive cloud sync locally (no keys are required for offline/local development).

## Architectural Guardrails

Before submitting a PR, read [`AGENTS.md`](AGENTS.md) for the frozen V2 data contracts and all 15 non-negotiable architectural guardrails. Highlights:

- **Strictly `schemaVersion: 2` native** — zero V1 compatibility shims (`driveFileId`, `quickNote`).
- **Offline-first & zero-OOM media** — never call `mediaBlobs.toArray()` (enumerate via `primaryKeys()` and read sequentially).
- **Workbox precache hygiene** — keep `alphatab/**`, `demo-assets/**`, `og-banner.png`, and `**/pdf.worker*.mjs` out of precache.
- **Lazy Google GSI only** — never add `accounts.google.com/gsi/client` to `index.html`.
- **Single-instance Universal Pop-Out & 7-layer `Esc` stack** — route all modal/dropdown `Escape` handling through `OverlayContext` (`<Modal>` / `useRegisterDismissibleDropdown`). Never add unauthorized standalone `Escape` listeners.
- **Mobile ergonomics (`375px`) & WCAG AA contrast** — keep primary touch targets `>= 44×44px`, use `max-md:text-base` on inputs, and support both Dark Studio and Outdoor High-Contrast Light tokens.
- **LED-free static brand assets** — never bake a sync status LED into static SVG/PNG brand assets.

## Verification Before Opening a PR

Run the full CI verification gate locally:

```bash
npm run verify
```

This runs ESLint, TypeScript typecheck, Vitest unit tests, production Vite build, Workbox precache & asset-budget checks, and architectural guardrail checks.

For UI or routing changes, also run the on-demand Playwright smoke suite:

```bash
npx playwright install chromium firefox
npm run test:e2e
```

## Pull Requests & Licensing

- Keep PRs focused, include unit tests for data/sync/music logic, and use the PR checklist.
- By contributing to Whipleash, you agree that your contributions will be licensed under the project's **GNU AGPLv3** license.
