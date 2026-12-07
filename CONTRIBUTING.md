# Contributing to Whipleash

Thank you for your interest in improving Whipleash. Whipleash is built as a local-first, offline-safe songbook (`schemaVersion: 2`).

## Getting Started

1. **Fork & clone** the repository and install dependencies with Node.js 22+:
   ```bash
   npm ci
   npm run dev
   ```
2. **Copy `.env.example` to `.env.local`** if you want to test Dropbox or Google Drive cloud sync locally (no keys are required for offline or local development).

## Architectural Guardrails

Before submitting a PR, read [`AGENTS.md`](AGENTS.md) for the frozen V2 data contracts and all architectural guardrails. Highlights:

- **Strictly `schemaVersion: 2` native:** zero V1 compatibility shims (`driveFileId`, `quickNote`).
- **Offline-first & zero-OOM media:** never call `mediaBlobs.toArray()` (enumerate via `primaryKeys()` and read sequentially).
- **Workbox precache hygiene:** keep `alphatab/**`, `demo-assets/**`, `og-banner.png`, and `**/pdf.worker*.mjs` out of precache.
- **Lazy Google GSI only:** never add `accounts.google.com/gsi/client` to `index.html`.
- **Single-instance Universal Pop-Out & 7-layer `Esc` stack:** route all modal and dropdown `Escape` handling through `OverlayContext` (`<Modal>` / `useRegisterDismissibleDropdown`). Never add unauthorized standalone `Escape` listeners.
- **Mobile ergonomics (`375px`) & WCAG AA contrast:** keep primary touch targets `>= 44×44px`, use `max-md:text-base` on inputs, and support both Dark Studio and Outdoor Light tokens.
- **LED-free static brand assets:** never bake a sync status LED into static SVG or PNG brand assets.

## Verification Before Opening a PR

Run the full CI verification gate locally:

```bash
npm run verify
```

This runs ESLint, TypeScript typecheck, Vitest unit tests, production Vite build, Workbox precache and asset-budget checks, and architectural guardrail checks.

For UI or routing changes, also run the Playwright smoke suite:

```bash
npx playwright install chromium firefox
npm run test:e2e
```

## Pull Requests & Licensing

- Keep PRs focused, include unit tests for data, sync, or music logic, and use the PR checklist.
- By contributing to Whipleash, you agree that your contributions will be licensed under the project's [AGPL-3.0-only](LICENSE) license.
